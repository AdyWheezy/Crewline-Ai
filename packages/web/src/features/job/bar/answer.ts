import type { Decision, Job, Task } from '@crewline/protocol';
import type { CommandInput } from '@crewline/protocol/commands';
import { useState } from 'react';
import { act } from '../../../state/act.ts';
import { confirm } from '../../../ui/confirm.ts';
import { draftOf, saveDraft } from '../changes/notes.ts';

type More = Partial<Pick<CommandInput<'decision.answer'>, 'text' | 'candidateId' | 'comments'>>;
/** Where the words about a decision are kept until they are sent. For a merge that is the candidate, so notes on its lines belong to it. */
export const wordsKey = (d: Decision): string => d.candidateId && d.kind === 'land' ? d.candidateId : d.id;

/**
 * True for the second half of a double click, which was meant for the button that stood here before. A first click always counts, however fast.
 * Keys don't say which press it was, and some phones don't either, so for those it goes by how long the button has been here.
 */
export function wasMeantForTheLast(e: Pick<MouseEvent, 'detail'> & { pointerType?: string }, since: number, now = Date.now()): boolean {
  return e.detail > 1 || now - since < (e.detail === 0 ? 700 : e.pointerType === 'touch' ? 300 : 0);
}

/** The button that was pressed is gone, and with it the place of whoever works with the keyboard. Goes to the button that opened this, or else to the page itself. */
export function keepFocus(opener?: string): void {
  if (document.activeElement !== document.body) return;
  const at = (opener && document.querySelector<HTMLElement>(`[data-decide] ${opener}`)) || document.querySelector<HTMLElement>('[data-scroller] [role=tabpanel]');
  at?.focus({ preventScroll: true });
}

/** What “Carry on” does: the whole job when that is paused, and otherwise only the one task somebody stopped. */
export const carryOnWith = (job: Pick<Job, 'id' | 'paused'>, task: Pick<Task, 'id'>): ['job.pause', CommandInput<'job.pause'>] | ['task.resume', CommandInput<'task.resume'>] =>
  job.paused ? ['job.pause', { id: job.id, paused: false }] : ['task.resume', { id: task.id }];

/** Sends an answer, and forgets what was written only once it has arrived. */
export function useAnswer(d: Decision): { busy: boolean; answer: (option: string, more?: More) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const answer = async (option: string, more: More = {}): Promise<boolean> => {
    if (busy) return false;
    if (option === 'drop' && !(await confirm(dropWords(d)))) return false;
    setBusy(true);
    const key = wordsKey(d), sent = draftOf(key), r = await act('decision.answer', { id: d.id, version: d.version, option, ...more });
    setBusy(false);
    if (r.ok) setTimeout(() => keepFocus(), 0);
    if (r.ok && draftOf(key) === sent && (more.text || more.comments?.length)) saveDraft(key, { comments: [], text: '' });
    return r.ok;
  };
  return { busy, answer };
}
const dropWords = (d: Decision) => (d.taskId
  ? { title: 'Leave this task out?', about: 'It is not merged, and nobody works on it any more. The branch is kept for 14 days.', yes: 'Leave it out', danger: true }
  : { title: 'Cancel this job?', about: 'Nothing is built. What was said about it stays in the job.', yes: 'Cancel the job', danger: true });
