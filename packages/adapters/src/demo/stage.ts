import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { AgentEvent, FileChange, Host, McpServerSpec, PermissionRequest, SessionSpec, ToolKind } from '@crewline/protocol';
import { clip, exitOf, findProgram, onAbort } from '../shared/index.ts';
import type { Turn } from '../shared/index.ts';
import type { ToolClient, ToolReply } from './mcp.ts';

export class Stopped extends Error {}
/** The host said no. A script can catch this and carry on. */
export class Denied extends Error {}

type Middle = Exclude<AgentEvent, { type: 'turn.completed' }>;
export interface Ran { code: number | null; output: string }

const TITLES: Record<string, string> = {
  get_brief: 'Read the brief', set_checklist: 'Update the checklist', ask: 'Ask a question', submit: 'Hand in the work',
  submit_plan: 'Hand in the plan', submit_review: 'Hand in the review', report_blocked: 'Say what is in the way',
};

/**
 * What a script can do. Everything here is real: files are written, programs run, and Crewline's tools are called.
 * Only the thinking is scripted.
 */
export class Stage {
  readonly spec: SessionSpec;
  readonly prompt: string;
  /** Counts the prompts in this session, from 1. */
  readonly turn: number;
  readonly signal: AbortSignal;
  /** Words sent while the agent was working. A script takes them out as it deals with them. */
  readonly notes: string[];
  #host: Host; #out: Turn; #tools: ToolClient | null; #speed: number;

  constructor(on: { spec: SessionSpec; prompt: string; turn: number; signal: AbortSignal; notes: string[]; host: Host; out: Turn; tools: ToolClient | null; speed: number }) {
    this.spec = on.spec; this.prompt = on.prompt; this.turn = on.turn; this.signal = on.signal; this.notes = on.notes;
    this.#host = on.host; this.#out = on.out; this.#tools = on.tools; this.#speed = on.speed;
  }

  get cwd(): string { return this.spec.cwd; }

  emit(event: Middle): void { this.#check(); this.#out.push(event); }

  /** Waits this long at speed 1, half as long at speed 2, and not at all at speed 0. */
  async pause(ms: number): Promise<void> {
    this.#check();
    if (this.#speed > 0 && ms > 0) await this.#sleep(ms / this.#speed);
    this.#check();
  }

  /** Goes quiet until it is stopped. */
  async hang(): Promise<never> {
    await new Promise<void>((done) => { onAbort(this.signal, done); });
    throw new Stopped();
  }

  async say(text: string): Promise<void> {
    const id = randomUUID();
    if (this.#speed > 0) for (const part of text.match(/\S+\s*/g) ?? []) { this.emit({ type: 'message.delta', id, text: part }); await this.pause(35); }
    else this.emit({ type: 'message.delta', id, text });
    this.emit({ type: 'message.completed', id, text });
    await this.pause(500);
  }

  async think(text: string): Promise<void> {
    await this.pause(700);
    this.emit({ type: 'reasoning', id: randomUUID(), text });
  }

  /** Null when there is no such file. */
  async read(path: string): Promise<string | null> {
    const id = this.#start('read', 'read', `Read ${path}`, { path });
    await this.pause(450);
    const text = await this.peek(path);
    this.emit({ type: 'tool.completed', id, status: text === null ? 'failed' : 'ok', output: text === null ? 'There is no such file.' : clip(text, 4000) });
    return text;
  }

  /** Reads without showing it as a step. */
  async peek(path: string): Promise<string | null> {
    this.#check();
    return readFile(this.#inside(path), 'utf8').then((t) => t.replaceAll('\r\n', '\n'), () => null);
  }

  async write(path: string, text: string): Promise<void> {
    const file = this.#inside(path), before = await this.peek(path);
    const change: FileChange = { path, change: before === null ? 'add' : 'edit' };
    const id = this.#start('edit', 'edit', `${before === null ? 'Create' : 'Edit'} ${path}`, { path });
    if (this.spec.access === 'read-only') return this.#deny(id, 'This agent may only read.');
    await this.#ask(id, { kind: 'edit', title: `${before === null ? 'Create' : 'Edit'} ${path}`, paths: [file], input: { path } });
    await this.pause(1100);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    this.emit({ type: 'tool.completed', id, status: 'ok', files: [change] });
  }

  /** Starts a program directly, never through a shell. `shown` is what a person would type to do the same. */
  async run(program: string, args: string[], shown = [program, ...args].join(' ')): Promise<Ran> {
    const id = this.#start('execute', 'shell', shown, { command: shown });
    await this.#ask(id, { kind: 'execute', title: shown, command: shown, input: { command: shown } });
    await this.pause(500);
    const ran = await this.quietly(program, args, (chunk) => this.#out.push({ type: 'tool.output', id, chunk }));
    this.emit({ type: 'tool.completed', id, status: ran.code === 0 ? 'ok' : 'failed', output: clip(ran.output, 6000), ...(ran.code === null ? {} : { exitCode: ran.code }) });
    await this.pause(300);
    return ran;
  }

  /** Runs a program without showing it as a step. For looking, never for changing anything. */
  async quietly(program: string, args: string[], onOutput: (chunk: string) => void = () => {}): Promise<Ran> {
    this.#check();
    const found = program === 'node' ? { file: process.execPath, args: [] } : findProgram(program, this.spec.env) ?? { file: program, args: [] };
    const proc = this.spec.launch({ file: found.file, args: [...found.args, ...args], cwd: this.cwd, env: this.spec.env });
    const ignore = onAbort(this.signal, () => { void proc.kill().catch(() => {}); });
    let output = '';
    const listen = (stream: NodeJS.ReadableStream): Promise<void> => new Promise((done) => {
      stream.on('data', (chunk: Buffer | string) => { output += chunk.toString(); onOutput(chunk.toString()); });
      stream.on('end', done); stream.on('close', done); stream.on('error', () => done());
    });
    const read = Promise.all([listen(proc.stdout), listen(proc.stderr)]);
    proc.stdin.on('error', () => {});
    proc.stdin.end();
    const exit = await exitOf(proc);
    await Promise.race([read, new Promise((done) => { setTimeout(done, 1000).unref(); })]);
    ignore();
    this.#check();
    if (exit.error) throw new Error(`${program} could not start. ${exit.error}`);
    return { code: exit.code, output };
  }

  /** Calls one of Crewline's own tools. */
  async call(tool: string, input: unknown = {}): Promise<ToolReply> {
    if (!this.#tools) throw new Error("This run came without Crewline's tools.");
    const id = this.#start('mcp', tool, TITLES[tool] ?? tool, input);
    await this.pause(250);
    const reply = await this.#tools.call(tool, input, this.signal).catch((err: unknown) => {
      this.#check();
      this.#out.push({ type: 'tool.completed', id, status: 'failed', output: err instanceof Error ? err.message : String(err) });
      throw err;
    });
    // The call may have ended this turn from the outside. That is a normal end, so it must not look like a failure.
    if (!this.signal.aborted) this.#out.push({ type: 'tool.completed', id, status: reply.isError ? 'failed' : 'ok', output: clip(reply.text, 4000) });
    this.#check();
    return reply;
  }

  #start(kind: ToolKind, name: string, title: string, input: unknown): string {
    const id = randomUUID();
    this.emit({ type: 'tool.started', id, kind, name, title, input });
    return id;
  }

  async #ask(toolId: string, req: Omit<PermissionRequest, 'id' | 'toolId'>): Promise<void> {
    const answer = await this.#host.decide({ id: randomUUID(), toolId, ...req }, this.signal);
    this.#check();
    if (!answer.allow) this.#deny(toolId, answer.reason);
  }
  #deny(id: string, reason: string): never {
    this.emit({ type: 'tool.completed', id, status: 'denied', output: reason });
    throw new Denied(reason);
  }

  #inside(path: string): string {
    const file = join(this.cwd, path), rel = relative(this.cwd, file);
    if (isAbsolute(path) || !rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error(`${path} is outside the working folder.`);
    return file;
  }
  #check(): void { if (this.signal.aborted || this.#out.done) throw new Stopped(); }
  async #sleep(ms: number): Promise<void> {
    let stop = (): void => {};
    await new Promise<void>((done) => { const timer = setTimeout(done, ms); stop = onAbort(this.signal, () => { clearTimeout(timer); done(); }); });
    stop();
  }
}

export const httpTools = (servers: McpServerSpec[]): Extract<McpServerSpec, { type: 'http' }> | undefined =>
  servers.find((s) => s.type === 'http');
