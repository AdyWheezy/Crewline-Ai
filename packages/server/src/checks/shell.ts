import { gitBash } from '../launch/gitBash.ts';
import { system32 } from '../launch/table.ts';

export interface ShellCommand { file: string; args: string[]; verbatim: boolean; env: Record<string, string>; shell: 'sh' | 'bash' | 'cmd' }

/**
 * A check is a command line that a person wrote and approved, so it is the one thing here that a shell runs.
 * On Windows that is Git's own bash when it's there, because most projects write their commands for one.
 * Errors join the rest of the output, so that everything stays in the order it was written.
 */
export function shellCommand(command: string, from: Record<string, string | undefined> = process.env, bash: string | null | undefined = undefined): ShellCommand {
  if (process.platform !== 'win32') return { file: '/bin/sh', args: ['-c', `exec 2>&1\n${command}`], verbatim: false, env: {}, shell: 'sh' };
  const found = bash === undefined ? gitBash(from) : bash;
  // Handed over in the environment: Windows and bash disagree about how quotes in an argument are written.
  if (found) return { file: found, args: ['-c', '[ -n "$CREWLINE_GROUP" ] && echo $$ > "$CREWLINE_GROUP"; exec 2>&1; unset CREWLINE_GROUP; c=$CREWLINE_COMMAND; unset CREWLINE_COMMAND; eval "$c"'], verbatim: false, env: { CREWLINE_COMMAND: command }, shell: 'bash' };
  // With /s, cmd takes off the outer quotes and leaves everything inside exactly as it was written.
  return { file: system32('cmd.exe'), args: ['/d', '/s', '/c', `"${command}"`], verbatim: true, env: {}, shell: 'cmd' };
}
