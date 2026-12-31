import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createAdaptorServer } from '@hono/node-server';
import type { Member, Snapshot } from '@crewline/protocol';
import { createApp } from '../app.ts';
import { Accounts } from '../auth/accounts.ts';
import { createHandlers } from '../commands/index.ts';
import { Search } from '../commands/search.ts';
import { settings } from '../commands/shared.ts';
import { Hub, type HubOptions } from '../live/hub.ts';
import { openSocket } from '../live/socket.ts';
import type { Config, Services } from '../ports.ts';
import type { Store } from '../store/store.ts';
import { cookieName } from './cookie.ts';
import { createGate, isLoopback } from './gate.ts';
import { createSite } from './site.ts';

export interface FrontOptions { hub?: HubOptions; fetch?: typeof fetch; beat?: number }

/** Everything a person's browser touches: the pages, the commands, the socket and the way in. */
export class Front {
  readonly accounts: Accounts;
  readonly hub: Hub;
  readonly search: Search;
  readonly #config: Config;
  readonly #options: FrontOptions;
  #port = 0;
  #close: (() => Promise<void>) | null = null;

  constructor(store: Store, config: Config, options: FrontOptions = {}) {
    this.#config = config; this.#options = options;
    this.accounts = new Accounts(store, config);
    this.search = new Search(store);
    const snapshot = (memberId: string): Snapshot | null => {
      const me: Member | null = store.get('member', memberId), current = settings(store);
      return me && !me.disabledAt ? { seq: store.seq, settings: current, state: store.snapshot(), me, edition: config.edition, version: config.version, demo: config.demo } : null;
    };
    this.hub = new Hub(store, snapshot, options.hub);
  }

  /** The address on this computer. Agents use it too. */
  get local(): string {
    const { host } = this.#config, any = host === '0.0.0.0' || host === '::' || isLoopback(host);
    return `http://${any ? (host === '::1' ? '[::1]' : '127.0.0.1') : host.includes(':') ? `[${host}]` : host}:${this.#port}`;
  }
  /** The address people use. */
  get url(): string { return this.#config.origins[0] ?? this.local; }

  async listen(services: Services, agentDoor: (request: Request) => Promise<Response>): Promise<void> {
    const { host, port, webDir } = this.#config, gate = createGate(this.#config), site = createSite(webDir);
    const handlers = createHandlers({ accounts: this.accounts, search: this.search, url: () => this.url, fetch: this.#options.fetch ?? fetch });
    const app = createApp({ services, accounts: this.accounts, handlers, gate, site, agentDoor });
    const server = createAdaptorServer({ fetch: app.fetch, serverOptions: { maxHeaderSize: 16 * 1024, requestTimeout: 60_000, headersTimeout: 15_000 } }) as Server;
    const socket = openSocket({ server, hub: this.hub, sessions: this.accounts.sessions, gate, cookie: cookieName(this.#config), ...(this.#options.beat ? { beat: this.#options.beat } : {}) });
    await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, host, () => { server.off('error', fail); done(); }); });
    this.#port = (server.address() as AddressInfo).port;
    this.#close = async () => {
      const closed = new Promise<void>((done) => server.close(() => done()));
      await socket.close();
      server.closeIdleConnections();
      const late = setTimeout(() => server.closeAllConnections(), 1500);
      await closed;
      clearTimeout(late);
    };
  }

  async close(): Promise<void> { await this.#close?.(); this.hub.close(); this.search.close(); }
}
