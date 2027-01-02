import { join } from 'node:path';
import { isLoopback } from '../http/gate.ts';
import { Refused, type Handlers } from '../ports.ts';

const quote = (text: string): string => (/^[\w@%+=:,./\\-]+$/.test(text) ? text : process.platform === 'win32' ? `"${text}"` : `'${text.replaceAll("'", `'\\''`)}'`);

/** The same work on the person's own computer. Only written out for them: Crewline doesn't touch their folder. */
export const checkout: Handlers = {
  'task.checkout'({ store, config }, { id }) {
    const task = store.must('task', id), project = store.must('project', task.projectId), candidate = task.candidateId ? store.get('candidate', task.candidateId) : null;
    if (!task.branch || !candidate) throw new Refused(409, "There's nothing to open yet. Wait until the agent hands something in.");
    const attempt = task.attemptId ? store.get('attempt', task.attemptId) : null;
    const pushed = store.list('landing', `taskId = ? and status = 'pr_open'`, id).length > 0;
    // Away from the server, only what was pushed can be reached.
    const here = config.isolation !== 'container' && config.origins.every((o) => isLoopback(new URL(o).hostname));
    const from = pushed ? 'origin' : here ? join(config.dataDir, 'git', project.id, 'mirror.git') : null;
    if (!from) return { commands: [], path: null };
    const name = `look/${task.branch.split('/').at(-1)}`;
    return {
      commands: [...(project.source.kind === 'local' && here ? [`cd ${quote(project.source.path)}`] : []), `git fetch ${quote(from)} +${pushed ? task.branch : candidate.headSha}:refs/heads/${name}`, `git switch ${name}`],
      path: here && attempt?.worktree ? attempt.worktree : null,
    };
  },
};
