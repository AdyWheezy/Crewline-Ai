import type { HttpBindings } from '@hono/node-server';
import { RANK, type AuthStep, type AuthSteps, type Edition, type Me, type Member } from '@crewline/protocol';
import { COMMANDS, TEAM_COMMANDS, type CommandName } from '@crewline/protocol/commands';
import { Hono } from 'hono';
import { STEP_INPUT, type Accounts } from './auth/accounts.ts';
import type { Session } from './auth/sessions.ts';
import { commandFor } from './cli/program.ts';
import { NEEDS } from './commands/shared.ts';
import { answerFor, refuse } from './http/answers.ts';
import { attachment } from './http/attachments.ts';
import { readBody } from './http/body.ts';
import { readCookie, sessionCookie } from './http/cookie.ts';
import { HEADERS, isLoopback, type Gate } from './http/gate.ts';
import { PAGE_KEY, type Pass } from './http/pass.ts';
import type { Site } from './http/site.ts';
import type { Handlers, Services } from './ports.ts';

export interface AppParts {
  services: Services; accounts: Accounts; handlers: Handlers; gate: Gate; pass: Pass; site: Site;
  /** The agents' own way in. It has its own token and never looks at the cookie. */
  agentDoor(request: Request): Promise<Response>;
}
type Env = { Bindings: HttpBindings };

const WITH_FILES: readonly CommandName[] = ['job.create', 'job.say'];
const SMALL = 1024 * 1024, LARGE = 48 * 1024 * 1024, AGENT = 2 * 1024 * 1024;
/** The demo has scripted agents and one sample project, and touches nothing else. */
const NOT_IN_DEMO: readonly CommandName[] = ['folders.list', 'project.inspect', 'project.create', 'connection.save', 'engine.save'];

/** An IPv4 address looks different on a server that listens on every kind of address. */
const plain = (address = ''): string => address.replace(/^::ffff:/i, '');

export function createApp({ services, accounts, handlers, gate, pass, site, agentDoor }: AppParts): Hono<Env> {
  const { config, log } = services, app = new Hono<Env>(), { cookie } = pass;
  const me = (member: Member): Me => ({ member, edition: config.edition, version: config.version, demo: config.demo, tryDemo: `${config.program ?? 'crewline'} demo` });
  // Strangers who can reach the sign-in screen don't need to know where the data is.
  const getLink = commandFor(config, 'link', isLoopback(config.host) && !config.origins.length);
  const secretIn = (request: Request): string | undefined => readCookie(request.headers.get('cookie'), cookie);
  const session = (request: Request): Session | null => { const secret = secretIn(request); return pass.fits(secret, request.headers.get(PAGE_KEY)) ? accounts.sessions.find(secret) : null; };
  const signedOut = (edition: Edition = config.edition): Response => { const next = accounts.next(); return refuse(401, 'signed-out', 'Sign in first.', { next, edition, ...(next === 'setup' ? {} : { getLink }) }); };
  const address = (env: HttpBindings, request: Request): string =>
    (config.trustProxy ? request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() : undefined) || env.incoming.socket.remoteAddress || 'unknown';

  async function json(request: Request, max: number): Promise<{ value: unknown } | Response> {
    // A form or an image on another site can't send this type without asking first, and we never say yes.
    if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid', 'Send this as JSON.');
    const body = await readBody(request, max);
    try { return { value: body.length ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) : {} }; } catch { return refuse(400, 'invalid', "That isn't valid JSON."); }
  }
  const check = <T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, value: unknown): { input: T } | Response => {
    const r = schema.safeParse(value);
    if (r.success) return { input: r.data };
    const issue = r.error.issues[0], field = issue?.path.map(String).join('.') ?? '';
    return refuse(400, 'invalid', field ? `Check "${field}": ${issue!.message}` : issue?.message ?? 'Something in that is missing.', field ? { field } : {});
  };

  app.use('*', async (c, next) => {
    await next();
    for (const [k, v] of Object.entries(HEADERS)) c.res.headers.set(k, v);
    if (!c.res.headers.has('content-security-policy')) c.res.headers.set('content-security-policy', `default-src 'none'; frame-ancestors 'none'`);
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'no-store');
  });
  app.use('*', async (c, next) => {
    const { host, origin } = c.env.incoming.headers;
    if (!gate.host(host)) return refuse(421, 'not-allowed', "This address isn't one Crewline knows. Add it with --origin to open it here.");
    const changes = c.req.method !== 'GET' && c.req.method !== 'HEAD';
    if (changes && c.req.path !== '/agent/mcp') {
      const site = c.req.header('sec-fetch-site');
      if (!gate.origin(origin, host) || (site && site !== 'same-origin')) return refuse(403, 'not-allowed', 'That came from another site, so it was refused.');
    }
    return next();
  });

  app.onError((err) => {
    const known = answerFor(err);
    if (known) return known;
    log('error', 'A request failed', { error: err.stack ?? String(err) });
    return refuse(500, 'failed', 'Something went wrong. The log has the details.');
  });

  app.get('/health', () => Response.json({ ok: true }));
  app.get('/api/me', (c) => { const s = session(c.req.raw); return s ? Response.json(me(s.member)) : signedOut(); });

  app.post('/api/:name', async (c) => {
    const who = session(c.req.raw);
    if (!who) return signedOut();
    const name = c.req.param('name') as CommandName;
    if (!Object.hasOwn(COMMANDS, name)) return refuse(404, 'not-found', "Crewline doesn't know how to do that.");
    const def = COMMANDS[name];
    if (config.edition === 'solo' && TEAM_COMMANDS.includes(name)) return refuse(403, 'solo', 'That is only in the team version.');
    if (RANK[who.member.role] < RANK[def.role]) return refuse(403, 'not-allowed', NEEDS[def.role]);
    if (config.demo && NOT_IN_DEMO.includes(name)) return refuse(403, 'refused', "The demo only works on its own sample project. Start Crewline without 'demo' to use yours.");
    const body = await json(c.req.raw, WITH_FILES.includes(name) ? LARGE : SMALL);
    if (body instanceof Response) return body;
    const parsed = check<unknown>(def.input, body.value);
    if (parsed instanceof Response) return parsed;
    const run = handlers[name] as ((s: Services, input: unknown, by: { member: Member; via: 'browser' }) => unknown) | undefined;
    if (!run) return refuse(404, 'not-found', "Crewline doesn't know how to do that.");
    return Response.json((await run(services, parsed.input, { member: who.member, via: 'browser' })) ?? null);
  });

  app.post('/auth/:step', async (c) => {
    const step = c.req.param('step') as AuthStep, request = c.req.raw;
    if (!Object.hasOwn(STEP_INPUT, step)) return refuse(404, 'not-found', "Crewline doesn't know how to do that.");
    const body = await json(request, 16 * 1024);
    if (body instanceof Response) return body;
    const parsed = check<unknown>(STEP_INPUT[step], body.value);
    if (parsed instanceof Response) return parsed;
    const from = address(c.env, request), secure = gate.secure(c.env.incoming.headers.origin), had = session(request);
    const said = parsed.input as AuthSteps[AuthStep], input = <K extends AuthStep>(_step: K) => said as AuthSteps[K];
    const enter = (member: Member, byLink = false): Response => {
      if (had) accounts.sessions.end(had.hash);
      const secret = accounts.sessions.create(member.id);
      if (byLink) accounts.markLinkSession(accounts.sessions.find(secret)!.hash);
      return Response.json(me(member), { headers: { 'set-cookie': sessionCookie(cookie, secret, secure), [PAGE_KEY]: pass.keyFor(secret) } });
    };
    switch (step) {
      case 'link': return enter(accounts.link(input(step), from), true);
      case 'password': return enter(await accounts.password(input(step), from));
      case 'setup': return enter(await accounts.setup(input(step), from));
      case 'join': return enter(await accounts.join(input(step), from));
      case 'new-password':
        if (!had) return signedOut();
        await accounts.newPassword(had, input(step), from);
        return Response.json(me(had.member));
      case 'sign-out':
        if (had && input(step).everywhere) accounts.sessions.endAll(had.member.id);
        else if (had) accounts.sessions.end(had.hash);
        return Response.json(null, { headers: { 'set-cookie': sessionCookie(cookie, null, secure) } });
    }
  });

  app.get('/files/:id', async (c) => {
    // An address in a page can't carry the key. These names are long and random, and only somebody with the key can learn them.
    if (!accounts.sessions.find(secretIn(c.req.raw))) return signedOut();
    return (await attachment(services, c.req.param('id'))) ?? refuse(404, 'not-found', 'That file no longer exists.');
  });

  app.all('/agent/mcp', async (c) => {
    // Agents aren't browsers. Anything that says it comes from a page isn't an agent.
    const { headers, socket } = c.env.incoming, from = plain(socket.remoteAddress);
    // They all run on this computer, so nothing that came over the network, through a proxy included, is one either.
    if (headers.origin || headers['x-forwarded-for'] || headers.forwarded || !(isLoopback(from) || from === plain(socket.localAddress))) return refuse(403, 'not-allowed', 'Only agents on this computer use this address.');
    const { method, url, headers: sent } = c.req.raw;
    return agentDoor(new Request(url, { method, headers: sent, ...(method === 'GET' || method === 'HEAD' ? {} : { body: Buffer.from(await readBody(c.req.raw, AGENT)) }) }));
  });

  app.all('*', (c) => {
    const path = c.req.path, reading = c.req.method === 'GET' || c.req.method === 'HEAD';
    return (reading && !/^\/(api|auth|files|agent|live)(\/|$)/.test(path) ? site.answer(path, c.req.raw.headers) : null) ?? refuse(404, 'not-found', "There's nothing here.");
  });
  return app;
}
