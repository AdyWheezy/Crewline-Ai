import { NO_USAGE, newId, type State } from '@crewline/protocol';
import type { CommandInput, CommandName } from '@crewline/protocol/commands';
import { firstLine } from '../lib/format.ts';
import type { App, Guess } from './store.ts';

/** Set aside with no time: until something about it changes. */
export const FOREVER = '9999-12-31T00:00:00.000Z';
type S = Pick<App, 'data' | 'me'>;
type Guesser<N extends CommandName> = (input: CommandInput<N>, s: S) => Guess[];
const stamp = () => { const at = new Date().toISOString(); return { version: 0, createdAt: at, updatedAt: at }; };
const files = (list: { name: string; mime: string; data: string }[] = []) => list.map((a) => ({ id: newId('file'), name: a.name, mime: a.mime, size: Math.floor(a.data.length * 0.75) }));

/** What each action will look like once the server agrees. Only things that are almost never refused, and never a merge. */
export const GUESS: { [N in CommandName]?: Guesser<N> } = {
  'decision.answer': ({ id, option, text }, { data, me }) => {
    const at = new Date().toISOString();
    return data.decision[id] ? [{ table: 'decision', id, patch: { status: 'answered', answer: { option, text: text || null, by: me?.id ?? '', at } } }] : [];
  },
  'decision.snooze': ({ id, until }) => [{ table: 'decision', id, patch: { snoozedUntil: until ?? FOREVER } }],
  'job.rename': ({ id, title }) => [{ table: 'job', id, patch: { title } }],
  'job.pause': ({ id, paused }) => [{ table: 'job', id, patch: { paused } }],
  'job.budget': ({ id, usd, tokens }) => [{ table: 'job', id, patch: { budgetUsd: usd, budgetTokens: tokens } }],
  'task.reassign': ({ id, builderId }) => [{ table: 'task', id, patch: { builderId } }],
  'agent.pause': ({ id, paused }) => [{ table: 'agent', id, patch: { paused } }],
  'me.update': ({ name }, { me }) => (me ? [{ table: 'member', id: me.id, patch: { name } }] : []),
  'job.create': (input, { me, data }) => {
    const id = newId('job'), before = new Set(Object.keys(data.job)), ask = input.ask.trim();
    const mine = (t: State): boolean => Object.values(t.job).some((j) => !before.has(j.id) && j.ownerId === me?.id && j.ask === ask);
    return [{ table: 'job', id, settled: mine, row: {
      id, ...stamp(), projectId: input.projectId, num: 0, title: firstLine(ask), ask, state: 'planning', ownerId: me?.id ?? '', paused: false,
      planMode: input.planMode ?? 'auto', builderId: input.builderId ?? null, baseBranch: input.baseBranch ?? data.project[input.projectId]?.defaultBranch ?? 'main',
      summary: null, plan: null, attachments: files(input.attachments), usage: NO_USAGE, budgetUsd: null, budgetTokens: null, doneAt: null,
    } }];
  },
  'job.say': (input, { me, data }) => {
    const id = newId('message'), before = new Set(Object.keys(data.message)), text = input.text.trim();
    return [{ table: 'message', id, settled: (t) => Object.values(t.message).some((m) => !before.has(m.id) && m.jobId === input.jobId && m.from.id === me?.id && m.text === text), row: {
      id, ...stamp(), jobId: input.jobId, taskId: input.taskId ?? null, from: { kind: 'person', id: me?.id ?? '', name: me?.name ?? 'You' }, text, attachments: files(input.attachments), delivery: 'queued',
    } }];
  },
};
/** A job that exists only on this screen, until the server gives it a number. */
export const isSending = (job: { num: number }): boolean => job.num === 0;
