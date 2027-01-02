/**
 * The tests every engine must pass, run against a fake program that speaks the engine's real wire format.
 *
 * The fake reads the scenario from CREWLINE_FAKE and writes a diary to CREWLINE_FAKE_LOG (see shared-fake.ts):
 *   hello      streams "Hello " and "there", then ends. Reports the tokens in COST
 *   ask        asks to run `npm test`. If allowed: notes 'ran', prints "tests passed". Then ends either way
 *   slow       starts a tool that runs longCommand(). When asked to stop, ends that command and the turn
 *   stuck      the same, but takes no notice when asked to stop
 *   steer      starts a tool, waits for a note, then ends saying "Heard: <the note>"
 *   crash      starts a tool, writes "boom" to its error output and exits with code 3
 *   malformed  prints a line that is not JSON, then does the same as hello
 *   long       a tool whose output is one line of LONG characters, then the same as hello
 *   unknown    sends a kind of message nobody has heard of, then the same as hello
 *   signed-out fails the way the engine does when nobody is signed in
 *   limit      fails the way the engine does at a usage limit that resets at RESETS
 * Whatever the scenario, resuming the session GONE fails the way the engine does for one it does not know.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { AgentEvent, AgentProcess, AgentProvider, AgentSession, Host, LaunchCommand, Launcher, McpServerSpec, PermissionAnswer, PermissionRequest, SessionSpec, TurnOutcome } from '@crewline/protocol';
import { COST, GONE, HELLO, LONG, RESETS } from './shared-fake.ts';

type Json = Record<string, unknown>;
export interface Harness {
  label: string;
  /** Wired to the fake program instead of the real one. Give it a short time to stop, so the tests stay quick. */
  provider: AgentProvider;
  /** Whether the fake was told about this MCP server, header or variables included. */
  sawMcp(diary: Diary, server: McpServerSpec): boolean;
  /** Whether the fake was told it may only read. */
  sawReadOnly(diary: Diary): boolean;
  sawInstructions(diary: Diary, text: string): boolean;
}
export interface Diary { all: Json[]; of(what: string): Json[]; start: { pid: number; argv: string[]; env: Record<string, string>; cwd: string }; received: Json[] }

/** Starts a real process, without any of the server's own environment. Ends the whole tree. */
export function testLauncher(seen: LaunchCommand[] = []): Launcher {
  return (cmd): AgentProcess => {
    seen.push(cmd);
    const windows = process.platform === 'win32';
    const child = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, windowsHide: true, detached: !windows, stdio: 'pipe' });
    const exited = new Promise<{ code: number | null; signal: string | null }>((done, fail) => { child.once('exit', (code, signal) => done({ code, signal })); child.once('error', fail); });
    exited.catch(() => {});
    return {
      pid: child.pid, stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, exited,
      kill: async () => {
        if (!child.pid) return;
        if (windows) await new Promise<void>((done) => { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).once('exit', () => done()).once('error', () => done()); });
        else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
        await exited.catch(() => {});
      },
    };
  };
}

export async function read(events: AsyncIterable<AgentEvent>, on?: (e: AgentEvent) => void): Promise<{ events: AgentEvent[]; outcome: TurnOutcome }> {
  const all: AgentEvent[] = [];
  for await (const e of events) { all.push(e); on?.(e); }
  const ends = all.filter((e) => e.type === 'turn.completed');
  assert.equal(ends.length, 1, 'exactly one turn.completed');
  assert.equal(all.at(-1), ends[0], 'turn.completed comes last');
  const open = new Set<string>();
  for (const e of all) { if (e.type === 'tool.started') open.add(e.id); if (e.type === 'tool.completed') open.delete(e.id); }
  assert.deepEqual([...open], [], 'every tool that started also ended');
  return { events: all, outcome: (ends[0] as Extract<AgentEvent, { type: 'turn.completed' }>).outcome };
}
export const only = <T extends AgentEvent['type']>(events: AgentEvent[], type: T): Extract<AgentEvent, { type: T }>[] => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);

/** Adds readings up the way the server does: a running total replaces the last one, the others are added. */
export function spent(events: AgentEvent[]): typeof COST {
  const totals = new Map<string | null, typeof COST>(), sum = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const add = (u: typeof COST): void => { for (const k of ['input', 'cacheRead', 'cacheWrite', 'output'] as const) sum[k] += u[k]; };
  for (const { usage } of only(events, 'usage')) { if (usage.scope === 'cumulative') totals.set(usage.model, usage); else add(usage); }
  for (const u of totals.values()) add(u);
  return sum;
}

async function gone(pid: number): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((r) => { setTimeout(r, 50); });
  }
  return false;
}

export function contract(h: Harness): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'crewline contract ')));
  after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  let n = 0;
  const say = (text: string) => [{ type: 'text' as const, text }];
  const never = new AbortController().signal;

  interface Opened { session: AgentSession; diary(): Diary; launched: LaunchCommand[]; asked: PermissionRequest[]; spec: SessionSpec }
  async function using(scenario: string, extra: Partial<SessionSpec>, decide: Host['decide'], fn: (o: Opened) => Promise<void>): Promise<void> {
    const log = join(root, `diary ${++n}.jsonl`), launched: LaunchCommand[] = [], asked: PermissionRequest[] = [];
    const keep = ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : []));
    const spec: SessionSpec = {
      runId: `run_${n}`, cwd: root, instructions: 'Be kind.', access: 'workspace-write', mcpServers: [],
      env: { ...Object.fromEntries(keep), HOME: root, CREWLINE_FAKE: scenario, CREWLINE_FAKE_LOG: log }, launch: testLauncher(launched), ...extra,
    };
    const diary = (): Diary => {
      const all = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Json);
      const of = (what: string) => all.filter((e) => e.what === what);
      return { all, of, start: of('start')[0] as unknown as Diary['start'], received: of('in').map((e) => e.message as Json) };
    };
    const session = await h.provider.open(spec, { decide: (req, signal) => { asked.push(req); return decide(req, signal); } }, never);
    try { await fn({ session, diary, launched, asked, spec }); } finally { await session.close(); }
    const d = diary();
    for (const { pid } of [...d.of('start'), ...d.of('child')]) assert.ok(await gone(pid as number), `process ${String(pid)} was left behind`);
  }
  const no = async (): Promise<PermissionAnswer> => ({ allow: false, reason: 'Nobody should have been asked.' });
  const open = (scenario: string, fn: (o: Opened) => Promise<void>, extra: Partial<SessionSpec> = {}) => using(scenario, extra, no, fn);
  const saidHello = (r: { outcome: TurnOutcome }): void => assert.deepEqual(r.outcome, { status: 'done', text: HELLO.join('') });

  describe(`${h.label} keeps the contract`, { concurrency: 4 }, () => {
    it('starts, streams and ends', () => open('hello', async ({ session, spec }) => {
      const { events, outcome } = await read(session.prompt(say('Hi'), never));
      const started = only(events, 'session.started');
      assert.equal(started.length, 1);
      assert.deepEqual(started[0]!.ref, session.ref);
      assert.equal(session.ref.engine, h.provider.id);
      assert.equal(session.ref.cwd, spec.cwd);
      assert.ok(session.ref.nativeId);
      const whole = only(events, 'message.completed');
      assert.deepEqual(whole.map((e) => e.text), [HELLO.join('')]);
      const deltas = only(events, 'message.delta');
      assert.deepEqual(deltas.map((e) => e.text), HELLO);
      assert.ok(deltas.every((e) => e.id === whole[0]!.id), 'the pieces belong to the message');
      assert.deepEqual(outcome, { status: 'done', text: HELLO.join('') });
    }));

    it('counts cached input once, over several turns', () => open('hello', async ({ session }) => {
      const first = await read(session.prompt(say('Hi'), never)), second = await read(session.prompt(say('Again'), never));
      if (session.capabilities.usage === 'none' || session.capabilities.usage === 'context-only') return assert.equal(only(first.events, 'usage').length, 0);
      assert.deepEqual(spent(first.events), COST);
      assert.deepEqual(spent([...first.events, ...second.events]), { input: 200, cacheRead: 1800, cacheWrite: 100, output: 40 });
    }));

    it('asks first, and goes ahead when allowed', () => using('ask', {}, async () => ({ allow: true }), async ({ session, asked, diary }) => {
      const { events, outcome } = await read(session.prompt(say('Test it'), never));
      assert.equal(asked.length, 1);
      assert.equal(asked[0]!.kind, 'execute');
      assert.equal(asked[0]!.command, 'npm test');
      assert.equal(diary().of('ran').length, 1);
      const done = only(events, 'tool.completed');
      assert.equal(done.length, 1);
      assert.equal(done[0]!.status, 'ok');
      assert.match(done[0]!.output ?? '', /tests passed/);
      assert.equal(asked[0]!.toolId, done[0]!.id);
      assert.equal(only(events, 'tool.started')[0]!.kind, 'execute');
      assert.equal(outcome.status, 'done');
    }));

    it('does not run what was refused, and carries on', () => using('ask', {}, async () => ({ allow: false, reason: 'Not today.' }), async ({ session, diary }) => {
      const { events, outcome } = await read(session.prompt(say('Test it'), never));
      assert.equal(diary().of('ran').length, 0);
      assert.deepEqual(only(events, 'tool.completed').map((e) => e.status), ['denied']);
      assert.equal(outcome.status, 'done');
    }));

    it('can refuse and stop', () => using('ask', {}, async () => ({ allow: false, reason: 'Stop.', stop: true }), async ({ session, diary }) => {
      assert.equal((await read(session.prompt(say('Test it'), never))).outcome.status, 'stopped');
      assert.equal(diary().of('ran').length, 0);
    }));

    it('treats a policy that breaks as a no', () => using('ask', {}, async () => { throw new Error('oops'); }, async ({ session, diary }) => {
      assert.equal((await read(session.prompt(say('Test it'), never))).outcome.status, 'done');
      assert.equal(diary().of('ran').length, 0);
    }));

    it('stops while a question is open, and takes the question back', async () => {
      const stop = new AbortController();
      let withdrawn = false;
      await using('ask', {}, (_req, signal) => new Promise(() => { signal.addEventListener('abort', () => { withdrawn = true; }); setTimeout(() => stop.abort(), 20); }), async ({ session, diary }) => {
        assert.equal((await read(session.prompt(say('Test it'), stop.signal))).outcome.status, 'stopped');
        assert.ok(withdrawn);
        assert.equal(diary().of('ran').length, 0);
      });
    });

    for (const scenario of ['slow', 'stuck']) {
      it(scenario === 'slow' ? 'stops in the middle of a tool' : 'stops even when the engine takes no notice', () => open(scenario, async ({ session, diary }) => {
        const stop = new AbortController();
        const { events, outcome } = await read(session.prompt(say('Go'), stop.signal), (e) => { if (e.type === 'tool.started') setTimeout(() => stop.abort(), 50); });
        assert.deepEqual(outcome, { status: 'stopped' });
        assert.deepEqual(only(events, 'tool.completed').map((e) => e.status), ['cancelled']);
        const child = diary().of('child')[0]!;
        assert.ok(await gone(child.pid as number), 'the command it was running has ended');
      }));
    }

    it('stops when nobody is reading any more', () => open('slow', async ({ session, diary }) => {
      for await (const e of session.prompt(say('Go'), never)) if (e.type === 'tool.started') break;
      while (!diary().of('child').length) await new Promise((r) => { setTimeout(r, 10); });
      assert.ok(await gone(diary().of('child')[0]!.pid as number));
    }));

    it('does nothing when it is stopped before it starts', () => open('hello', async ({ session }) => {
      const { events, outcome } = await read(session.prompt(say('Hi'), AbortSignal.abort()));
      assert.deepEqual(outcome, { status: 'stopped' });
      assert.equal(only(events, 'message.completed').length, 0);
    }));

    it('ends the turn when it is closed in the middle', () => open('slow', async ({ session }) => {
      let closing: Promise<void> | undefined;
      const { outcome } = await read(session.prompt(say('Go'), never), (e) => { if (e.type === 'tool.started') closing = session.close(); });
      assert.deepEqual(outcome, { status: 'stopped' });
      await closing;
    }));

    it('hears a note while it works, or says it cannot', () => open('steer', async ({ session }) => {
      if (!session.capabilities.steer) return assert.equal(session.steer, undefined);
      let told: Promise<void> | undefined;
      const { outcome } = await read(session.prompt(say('Go'), never), (e) => { if (e.type === 'tool.started') told ??= session.steer!(say('use tabs')); });
      await told;
      assert.deepEqual(outcome, { status: 'done', text: 'Heard: use tabs' });
      await assert.rejects(session.steer!(say('too late')));
    }));

    it('carries on an earlier session', async () => {
      if (h.provider.id === 'demo') return;
      const nativeId = '11111111-1111-4111-8111-111111111111';
      await open('hello', async ({ session, diary }) => {
        const r = await read(session.prompt(say('Hi'), never));
        saidHello(r);
        assert.equal(session.ref.nativeId, nativeId);
        assert.equal(only(r.events, 'message.completed').length, 1, 'old messages are not shown again');
        assert.ok(JSON.stringify([diary().start.argv, diary().received]).includes(nativeId));
      }, { resume: { engine: h.provider.id, nativeId, cwd: root } });
    });

    it('says so when the earlier session is gone', () => open('hello', async ({ session }) => {
      const { events, outcome } = await read(session.prompt(say('Hi'), never));
      assert.equal(outcome.status, 'failed');
      assert.equal(only(events, 'notice').filter((e) => e.code === 'session-gone').length, 1);
      assert.equal(only(events, 'message.completed').length, 0);
    }, { resume: { engine: h.provider.id, nativeId: GONE, cwd: root } }));

    it('does not take a session from another engine', async () => {
      await assert.rejects(open('hello', async () => {}, { resume: { engine: 'acp:someone-else', nativeId: 'x', cwd: root } }));
    });

    it('survives a crash, and explains it', () => open('crash', async ({ session }) => {
      const { events, outcome } = await read(session.prompt(say('Hi'), never));
      assert.ok(outcome.status === 'failed' && outcome.code === 'crashed', JSON.stringify(outcome));
      assert.match(outcome.message, /boom/);
      assert.deepEqual(only(events, 'tool.completed').map((e) => e.status), ['cancelled']);
      assert.equal((await read(session.prompt(say('Still there?'), never))).outcome.status, 'failed');
    }));

    it('skips a line that is not JSON', () => open('malformed', async ({ session }) => saidHello(await read(session.prompt(say('Hi'), never)))));
    it('takes no notice of messages it does not know', () => open('unknown', async ({ session }) => saidHello(await read(session.prompt(say('Hi'), never)))));
    it('reads a very long line', () => open('long', async ({ session }) => {
      const r = await read(session.prompt(say('Hi'), never));
      saidHello(r);
      const output = only(r.events, 'tool.completed')[0]?.output ?? only(r.events, 'tool.output').map((e) => e.chunk).join('');
      assert.ok(output.startsWith('xxxx') && output.length < LONG, 'long output is cut, not lost');
    }));

    it('knows when nobody is signed in', () => open('signed-out', async ({ session }) => {
      const { outcome } = await read(session.prompt(say('Hi'), never));
      assert.ok(outcome.status === 'failed' && outcome.code === 'auth', JSON.stringify(outcome));
    }));

    it('knows when a limit is reached', () => open('limit', async ({ session }) => {
      const { events, outcome } = await read(session.prompt(say('Hi'), never));
      assert.ok(outcome.status === 'failed' && outcome.code === 'limit', JSON.stringify(outcome));
      const limit = only(events, 'limit').find((e) => e.status === 'reached');
      if (limit) { assert.equal(limit.resetsAt, RESETS); assert.equal(outcome.retryAt, RESETS); }
    }));

    it('passes on its tools and its instructions', () => {
      const servers: McpServerSpec[] = [
        { name: 'crewline', type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer run-token' } },
        { name: 'bridge', type: 'stdio', command: process.execPath, args: ['a file.js', '--x'], env: { TOKEN: 'abc' } },
      ];
      const long = `Be "kind".\n${'More rules. '.repeat(2000)}`;
      return open('hello', async ({ session, diary }) => {
        saidHello(await read(session.prompt(say('Hi'), never)));
        for (const s of servers) if (session.capabilities.mcp[s.type]) assert.ok(h.sawMcp(diary(), s), `${s.name} was not passed on`);
        assert.ok(h.sawInstructions(diary(), long));
      }, { mcpServers: servers, instructions: long });
    });

    it('is held to reading when it may only read', () => open('hello', async ({ session, diary }) => {
      saidHello(await read(session.prompt(say('Hi'), never)));
      if (session.capabilities.readOnly === 'enforced') assert.ok(h.sawReadOnly(diary()));
    }, { access: 'read-only' }));

    it('gets the environment it was given, and only settings of its own on top', async () => {
      process.env.CREWLINE_TEST_SECRET = 'do not pass on';
      try {
        await open('hello', async ({ session, launched, diary, spec }) => {
          saidHello(await read(session.prompt(say('Hi'), never)));
          for (const cmd of launched) { assert.deepEqual({ ...cmd.env, ...spec.env }, cmd.env); assert.deepEqual(Object.keys(cmd.env).filter((k) => !(k in spec.env) && !/^(CREWLINE_MCP_\d+|OPENCODE_\w+)$/.test(k)), []); assert.equal(cmd.cwd, spec.cwd); }
          assert.equal(diary().start.env.CREWLINE_TEST_SECRET, undefined);
          assert.equal(realpathSync(diary().start.cwd), root);
        });
      } finally { delete process.env.CREWLINE_TEST_SECRET; }
    });
  });
}
