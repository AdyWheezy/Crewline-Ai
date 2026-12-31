import type { AgentProcess, FailureCode } from '@crewline/protocol';
import { MAX_LINE, readJsonLines, writeJsonLine } from './lines.ts';
import { endProcess, exitOf, stderrTail, wait, type Exit } from './process.ts';

/** An engine that could not be started. Once a session is open, problems arrive as a failed turn instead. */
export class EngineError extends Error {
  readonly code: FailureCode;
  constructor(code: FailureCode, message: string) { super(message); this.name = 'EngineError'; this.code = code; }
}

/** A program that talks in JSON lines: what it says, what it is told, and how it ended. */
export class Wire {
  readonly #proc: AgentProcess;
  readonly stderr: () => string;
  /** Settles once the program has ended and everything it wrote has been read. */
  readonly ended: Promise<Exit>;
  exit: Exit | null = null;

  constructor(proc: AgentProcess, on: { message(m: Record<string, unknown>): void; bad(why: 'malformed' | 'too-long'): void }, maxLine = MAX_LINE) {
    this.#proc = proc;
    this.stderr = stderrTail(proc.stderr);
    proc.stdin.on('error', () => {});
    const drained = new Promise<void>((done) => readJsonLines(proc.stdout, { value: (m) => on.message(m), bad: (why) => on.bad(why), end: done }, maxLine));
    this.ended = exitOf(proc).then(async (exit) => {
      // A child the program left behind can hold the pipe open for ever, so waiting for the last lines has a limit.
      await Promise.race([drained, wait(1000)]);
      this.exit = exit;
      return exit;
    });
  }

  get pid(): number | undefined { return this.#proc.pid; }
  send(message: unknown): void { if (!this.exit) writeJsonLine(this.#proc.stdin, message); }
  kill(): Promise<void> { return this.#proc.kill().catch(() => {}); }
  /** Closes its input so it can save and leave, then ends whatever is left. */
  close(graceMs?: number): Promise<void> { return endProcess(this.#proc, graceMs); }
}
