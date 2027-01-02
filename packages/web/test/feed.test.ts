import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Step } from '@crewline/protocol';
import { busyWith, feedOf, stepOf, stepWord, termLines, wiresOf } from '../src/features/chat/feed.ts';

const at = (n: number): string => new Date(Date.UTC(2026, 0, 1, 10, n)).toISOString();
const rows = (...list: { id: string; [more: string]: unknown }[]): any => Object.fromEntries(list.map((r) => [r.id, r]));
const job = (id: string, projectId: string, n: number, more = {}) => ({ id, projectId, ask: `ask ${id}`, createdAt: at(n), plan: null, ...more });
const msg = (id: string, jobId: string, n: number, kind: 'person' | 'agent' | 'system', text: string, more = {}) => ({ id, jobId, taskId: null, from: { kind, id: kind === 'agent' ? 'agt_p' : 'mem_1', name: 'x' }, text, createdAt: at(n), delivery: null, attachments: [], ...more });

test('a chat holds one project, in the order things happened, and says each thing once', () => {
  const feed = feedOf({
    job: rows(job('job_1', 'prj_a', 0, { plan: { tasks: [] } }), job('job_2', 'prj_b', 1), job('job_3', 'prj_a', 6)),
    task: rows({ id: 'tsk_1', jobId: 'job_1', phase: 'building' }, { id: 'tsk_3', jobId: 'job_3', phase: 'ready' }, { id: 'tsk_4', jobId: 'job_2', phase: 'dropped' }),
    message: rows(msg('msg_1', 'job_1', 0, 'person', 'ask job_1'), msg('msg_2', 'job_1', 2, 'agent', 'The plan'), msg('msg_3', 'job_2', 3, 'agent', 'elsewhere'), msg('msg_4', 'job_1', 4, 'agent', 'Handed in', { taskId: 'tsk_1' }), msg('msg_5', 'job_1', 8, 'person', 'Beside it')),
    run: rows({ id: 'run_1', jobId: 'job_1', status: 'running', createdAt: at(3), startedAt: at(3) }, { id: 'run_0', jobId: 'job_1', status: 'ended', createdAt: at(1), startedAt: at(1) }),
    decision: rows({ id: 'dec_1', projectId: 'prj_a', jobId: 'job_1', status: 'answered', createdAt: at(7), answer: { text: 'Beside it' } }, { id: 'dec_2', projectId: 'prj_a', jobId: 'job_1', status: 'expired', createdAt: at(5), answer: null },
      { id: 'dec_3', projectId: 'prj_b', jobId: 'job_2', status: 'open', createdAt: at(5), answer: null }),
  }, 'prj_a');
  assert.deepEqual(feed.map((x) => x.key), ['ajob_1', 'mmsg_2', 'rrun_1', 'mmsg_4', 'ajob_3', 'ddec_1'], 'the request and the answer in words are not said twice, and a run that ended is gone');
  const tasks = Object.fromEntries(feed.map((x) => [x.key, 'tasks' in x && x.tasks]));
  assert.deepEqual([tasks.ajob_1, tasks.mmsg_2, tasks.mmsg_4, tasks.ajob_3], [false, true, false, true], 'the tasks are under the planner’s words, or under the request when no planner wrote');
});

test('a task says where it is in one or two words', () => {
  const t = (phase: string, hold: { kind: string } | null = null, attempts = 1): any => ({ phase, hold, counters: { attempts } });
  assert.deepEqual([stepOf(t('draft')).at, stepOf(t('ready')).at, stepOf(t('reviewing')).at, stepOf(t('done')).at], [0, 0, 3, 7]);
  assert.deepEqual([stepOf(t('building')).held, stepOf(t('building', { kind: 'question' })).held, stepOf(t('approving')).held, stepOf(t('building', { kind: 'paused' })).held], [false, true, true, false]);
  assert.deepEqual(['building', 'approving', 'done', 'dropped'].map((p) => stepWord(t(p))), ['building', 'needs you', 'merged', 'left out']);
  assert.deepEqual([stepWord(t('building', null, 2)), stepWord(t('building', { kind: 'question' })), stepWord(t('building', { kind: 'paused' })), stepWord(t('ready', { kind: 'limit' }))], ['building, attempt 2', 'needs you', 'paused', 'waiting for a limit']);
});

test('a terminal shows only what the agent said and ran', () => {
  const step = (n: number, more: Partial<Step>): Step => ({ runId: 'run_1', n, at: at(n), kind: 'tool', tool: null, name: null, title: '', body: null, status: null, exitCode: null, ms: null, ...more });
  const steps = [step(1, { kind: 'reasoning', title: 'hmm' }), step(2, { kind: 'message', title: 'I start with the test.' }), step(3, { tool: 'execute', title: 'Run: npm test', status: 'failed' }), step(4, { tool: 'edit', title: 'src/a.ts', status: 'ok' }),
    step(5, { tool: 'execute', title: 'npm test', status: 'ok' }), step(6, { tool: 'mcp', name: 'submit', title: 'crewline: submit', status: 'ok' }), step(7, { tool: 'execute', title: 'git status', status: 'running' })];
  assert.deepEqual(termLines(steps, 'Now the\nlast part', 10).map((l) => [l.look, l.text]), [['say', 'I start with the test.'], ['bad', '✕ npm test'], ['', 'edit src/a.ts'], ['ok', '✓ npm test'], ['run', '› git status'], ['say', 'last part']]);
  assert.deepEqual(termLines(steps, '', 2).map((l) => l.text), ['✓ npm test', '› git status']);
  assert.deepEqual(termLines([], '', 3), []);
});

test('an agent is joined to what it works on, and work that waits for a person is joined to who built it', () => {
  const s: any = {
    agent: rows({ id: 'agt_a' }, { id: 'agt_b' }, { id: 'agt_c' }),
    run: rows({ id: 'run_1', agentId: 'agt_a', jobId: 'job_1', taskId: 'tsk_1', status: 'running' }, { id: 'run_2', agentId: 'agt_b', jobId: 'job_1', taskId: 'tsk_2', status: 'ended' }, { id: 'run_3', agentId: 'agt_b', jobId: 'job_2', taskId: null, status: 'starting' }),
    task: rows({ id: 'tsk_1', builderId: 'agt_a', phase: 'building', hold: null }, { id: 'tsk_2', builderId: 'agt_c', phase: 'approving', hold: null }, { id: 'tsk_3', builderId: 'agt_c', phase: 'building', hold: { kind: 'question' } }, { id: 'tsk_4', builderId: 'agt_gone', phase: 'approving', hold: null }),
    decision: rows({ id: 'dec_1', status: 'open', kind: 'question', runId: null, taskId: 'tsk_3' }, { id: 'dec_2', status: 'open', kind: 'land', runId: null, taskId: 'tsk_2' }, { id: 'dec_3', status: 'answered', kind: 'question', runId: 'run_1', taskId: 'tsk_1' }),
  };
  const busy = busyWith(s);
  assert.deepEqual([...busy.keys()].sort(), ['agt_a', 'agt_b', 'agt_c']);
  assert.deepEqual([busy.get('agt_a')!.run!.id, busy.get('agt_a')!.asking, busy.get('agt_c')!.run, busy.get('agt_c')!.asking!.id], ['run_1', null, null, 'dec_1']);
  assert.deepEqual(wiresOf(s).map((w) => [w.from, w.to, w.held]).sort(), [['agt_a', 'tsk_1', false], ['agt_b', 'job:job_2', false], ['agt_c', 'tsk_2', true], ['agt_c', 'tsk_3', true]]);
});
