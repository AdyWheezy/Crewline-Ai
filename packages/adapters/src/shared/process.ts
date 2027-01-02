import type { AgentProcess, LaunchCommand, Launcher } from '@crewline/protocol';

export interface Exit { code: number | null; signal: string | null; error?: string }

/** The end of what a program wrote to its error stream, to explain a crash. Reading it also stops the pipe from filling up. */
export function stderrTail(stream: NodeJS.ReadableStream, max = 8000): () => string {
  let kept = '';
  stream.on('data', (chunk: Buffer | string) => { kept = (kept + chunk.toString()).slice(-max); });
  stream.on('error', () => {});
  return () => kept.trim();
}

/** Never rejects: a program that could not start counts as one that ended. */
export function exitOf(proc: AgentProcess): Promise<Exit> {
  return proc.exited.then((e): Exit => e, (err: unknown): Exit => ({ code: null, signal: null, error: err instanceof Error ? err.message : String(err) }));
}

export const wait = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms).unref(); });

/** Lets a program end by itself for a moment, then ends it and everything it started. */
export async function endProcess(proc: AgentProcess, graceMs = 1500): Promise<void> {
  proc.stdin.on('error', () => {});
  proc.stdin.end();
  await Promise.race([exitOf(proc), wait(graceMs)]);
  // Always, even after a clean exit: what it started may still be running.
  await proc.kill().catch(() => {});
}

/** Runs a short command to its end, for a version or a sign-in state. Null when it did not start or took too long. */
export async function runBriefly(launch: Launcher, cmd: LaunchCommand, timeoutMs = 15_000): Promise<{ code: number | null; stdout: string; stderr: string } | null> {
  let proc: AgentProcess;
  try { proc = launch(cmd); } catch { return null; }
  let stdout = '';
  const closed = new Promise<void>((done) => { proc.stdout.on('end', done); proc.stdout.on('close', done); proc.stdout.on('error', () => done()); });
  proc.stdout.on('data', (d: Buffer | string) => { if (stdout.length < 1_000_000) stdout += d.toString(); });
  const stderr = stderrTail(proc.stderr);
  proc.stdin.on('error', () => {});
  proc.stdin.end();
  const exit = await Promise.race([Promise.all([exitOf(proc), closed]).then(([e]) => e), exitOf(proc).then(async (e) => { await wait(500); return e; }), wait(timeoutMs).then(() => null)]);
  if (!exit) { await proc.kill().catch(() => {}); return null; }
  return exit.error ? null : { code: exit.code, stdout, stderr: stderr() };
}
