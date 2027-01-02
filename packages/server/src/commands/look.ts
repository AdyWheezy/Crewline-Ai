import type { LogEntry } from '@crewline/protocol';
import { Refused, type Handlers } from '../ports.ts';

/** Reading more than the snapshot holds. Nothing here changes anything. */
export const look: Handlers = {
  'run.steps'({ store }, { runId, before, limit }) {
    const steps = store.steps(runId, before, limit + 1);
    return { steps: steps.slice(-limit), more: steps.length > limit };
  },

  async 'candidate.diff'({ store, git }, { id, since }) {
    const candidate = store.must('candidate', id), from = since ? store.must('candidate', since) : null;
    if (from && from.taskId !== candidate.taskId) throw new Refused(422, 'Those are from two different tasks.');
    const project = store.must('project', store.must('task', candidate.taskId).projectId);
    return git.diff(project, from?.headSha ?? candidate.baseSha, candidate.headSha);
  },

  async 'check.log'({ store, checks, vault }, { id }) {
    const result = store.must('check_result', id);
    const log = result.logId ? await checks.log(result.logId) : { text: result.tail ?? '', truncated: false };
    return { ...log, text: vault.redact(log.text) };
  },

  'history.list'({ store }, { projectId, jobId, before, limit }) {
    const where = [`text != ''`], args: (string | number)[] = [];
    for (const [sql, v] of [['projectId = ?', projectId], ['jobId = ?', jobId], ['seq < ?', before]] as const) if (v !== undefined) { where.push(sql); args.push(v); }
    const rows = store.all<Omit<LogEntry, 'actor'> & { actor: string }>(`select seq, at, type, actor, projectId, jobId, taskId, text from event where ${where.join(' and ')} order by seq desc limit ?`, ...args, limit + 1);
    return { entries: rows.slice(0, limit).map((r) => ({ ...r, actor: JSON.parse(r.actor) as LogEntry['actor'] })), more: rows.length > limit };
  },

  'jobs.list'({ store }, { projectId, state, before, limit }) {
    const where = ['1'], args: string[] = [];
    for (const [sql, v] of [['projectId = ?', projectId], ['state = ?', state], [`json_extract(doc, '$.createdAt') < ?`, before]] as const) if (v) { where.push(sql); args.push(v); }
    const jobs = store.list('job', `${where.join(' and ')} order by json_extract(doc, '$.createdAt') desc, id desc limit ?`, ...args, limit + 1);
    const shown = jobs.slice(0, limit);
    const tasks = shown.length ? store.list('task', 'jobId in (select value from json_each(?))', JSON.stringify(shown.map((j) => j.id))) : [];
    return { jobs: shown, tasks, more: jobs.length > limit };
  },

  'project.feed'({ store }, { projectId, before, limit }) { store.must('project', projectId); return store.feedRows(projectId, before, limit); },

  'job.load'({ store }, { id }) { store.must('job', id); return { changes: store.jobRows(id) }; },
};
