import { execFile } from 'node:child_process';

/**
 * Pauses an agent's browser while the agent isn't using it.
 *
 * There is no graphics card in the container, so a page with an animation is drawn by the processor, frame after
 * frame, for as long as it stays open: one page left open took three of a server's four cores. The page has to stay
 * open (the agent comes back to it), so between browser calls the browser is frozen (SIGSTOP) and picks up exactly
 * where it was (SIGCONT) at the next one.
 *
 * Only the browser that Playwright MCP started is touched, found as that process's descendants: browsers from the
 * agent's own test runs belong to those runs.
 */

export const PAUSE_AFTER_MS = 20_000;

export type Proc = { pid: number; ppid: number; uid: number; args: string };

/** Every process below the agent's Playwright MCP servers, not the servers themselves. */
export function browserPids(procs: Proc[], uid: number): number[] {
  const children = new Map<number, Proc[]>();
  for (const p of procs) if (p.uid === uid) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
  const found = new Set<number>();
  const queue = procs.filter((p) => p.uid === uid && /@playwright[\\/]mcp[\\/]cli\.js/.test(p.args)).map((p) => p.pid);
  while (queue.length) {
    for (const c of children.get(queue.pop()!) ?? []) {
      if (found.has(c.pid)) continue;
      found.add(c.pid);
      queue.push(c.pid);
    }
  }
  return [...found];
}

export function parsePs(out: string): Proc[] {
  return out.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), args: m[4] }] : [];
  });
}

function processes(): Promise<Proc[]> {
  return new Promise((resolve) => execFile('ps', ['-eo', 'pid=,ppid=,uid=,args=', '-ww'], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 }, (err, out) => resolve(err ? [] : parsePs(out))));
}

type Signal = (uid: number, signal: 'SIGSTOP' | 'SIGCONT') => Promise<void>;

async function signalBrowser(uid: number, signal: 'SIGSTOP' | 'SIGCONT'): Promise<void> {
  for (const pid of browserPids(await processes(), uid)) {
    try { process.kill(pid, signal); } catch { /* it ended in the meantime */ }
  }
}

/** Counts browser calls per agent user, since one agent can have two runs with a browser each. */
export class IdleBrowsers {
  private users = new Map<number, { busy: number; paused: boolean; timer: NodeJS.Timeout | null; last: Promise<void> }>();
  private signal: Signal;
  private after: number;

  constructor(signal: Signal = signalBrowser, after = PAUSE_AFTER_MS) {
    this.signal = signal;
    this.after = after;
  }

  /** Before a browser call. Resolves once the browser is awake. */
  async begin(uid: number): Promise<void> {
    const u = this.user(uid);
    u.busy++;
    if (u.timer) clearTimeout(u.timer);
    u.timer = null;
    if (u.paused) {
      u.paused = false;
      u.last = u.last.then(() => this.signal(uid, 'SIGCONT')).catch(() => {});
    }
    await u.last;
  }

  /** After a browser call. The browser is paused if no other call follows soon. */
  end(uid: number): void {
    const u = this.user(uid);
    u.busy = Math.max(0, u.busy - 1);
    if (u.busy) return;
    if (u.timer) clearTimeout(u.timer);
    u.timer = setTimeout(() => {
      u.timer = null;
      u.paused = true;
      u.last = u.last.then(() => this.signal(uid, 'SIGSTOP')).catch(() => {});
    }, this.after);
    u.timer.unref();
  }

  /** The agent has no run left, so its processes are gone. */
  forget(uid: number): void {
    const u = this.users.get(uid);
    if (u?.timer) clearTimeout(u.timer);
    this.users.delete(uid);
  }

  private user(uid: number) {
    let u = this.users.get(uid);
    if (!u) this.users.set(uid, u = { busy: 0, paused: false, timer: null, last: Promise.resolve() });
    return u;
  }
}

export const idleBrowsers = new IdleBrowsers();
