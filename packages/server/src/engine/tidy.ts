import { existsSync } from 'node:fs';
import type { Services } from '../ports.ts';
import { problem } from './text.ts';

const DAY = 86_400_000;
/** Only of interest while it happens. Everything else that people can read under History stays. */
const PASSING = ['run.progress', 'task.activity', 'task.checklist', 'task.told', 'attempt.session', 'attempt.ready', 'snapshot.saved', 'job.summary', 'message.delivery', 'message.delivered',
  'engine.limits', 'engine.checked', 'check.started', 'check.reused', 'landing.combining', 'landing.proving', 'landing.pushing'];
/** A browser that was closed longer than this gets everything anew instead of what it missed. */
const LOG_DAYS = 2;
/** What an agent did, step by step, is kept for this long unless the settings say otherwise. */
export const STEP_DAYS = 30;
/** The folder of a task stays a day after it ended. Its branch stays longer, which is for git to say. */
const FOLDER_DAYS = 1;

/** Clears away what nobody will ask for again. Meant for once a day. Works in small bites, so nobody has to wait for it. */
export async function tidyUp(s: Pick<Services, 'store' | 'git' | 'log'>, stopped: () => boolean = () => false): Promise<{ runs: number; folders: number }> {
  const { store } = s, now = store.now().getTime(), ago = (days: number): string => new Date(now - days * DAY).toISOString();
  const breathe = (): Promise<void> => new Promise((done) => { setImmediate(done); });
  let runs = 0, folders = 0;
  while (!stopped() && store.trimLog(ago(LOG_DAYS), PASSING)) await breathe();

  const before = ago(store.list('settings')[0]?.keepStepsDays ?? STEP_DAYS);
  for (let last: string | null = ''; !stopped() && (last = store.forgetSteps(before, last)) !== null; runs++) await breathe();

  // Every task had a whole copy of the project to work in.
  const closed = stopped() ? [] : store.all<{ id: string; projectId: string; at: string }>(`select attempt.id, task.projectId, json_extract(attempt.doc, '$.worktree') as at from attempt join task on task.id = attempt.taskId where task.phase in ('done', 'dropped') and json_extract(task.doc, '$.doneAt') < ? order by attempt.id`, ago(FOLDER_DAYS));
  for (const [i, { id, projectId, at }] of closed.entries()) {
    if (i % 100 === 99) await breathe();
    if (stopped()) break;
    const project = store.get('project', projectId);
    if (!at || !project || !existsSync(at)) continue;
    try { await s.git.removeWorktree(project, at); folders++; } catch (err) { s.log('warn', 'An old work folder could not be removed', { attempt: id, error: problem(err) }); }
  }
  return { runs, folders };
}
