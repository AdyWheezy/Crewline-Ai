import type { Decision } from '@crewline/protocol';
import type { CommandInput } from '@crewline/protocol/commands';
import { useState } from 'react';
import { act } from '../../../state/act.ts';
import { confirm } from '../../../ui/confirm.ts';
import { draftOf, saveDraft } from '../changes/notes.ts';

type More = Partial<Pick<CommandInput<'decision.answer'>, 'text' | 'candidateId' | 'comments'>>;
/** Where the words about a decision are kept until they are sent. For a merge that is the candidate, so notes on its lines belong to it. */
export const wordsKey = (d: Decision): string => d.candidateId && d.kind === 'land' ? d.candidateId : d.id;

/** Sends an answer, and forgets what was written only once it has arrived. */
export function useAnswer(d: Decision): { busy: boolean; answer: (option: string, more?: More) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const answer = async (option: string, more: More = {}): Promise<boolean> => {
    if (busy) return false;
    if (option === 'drop' && !(await confirm(dropWords(d)))) return false;
    setBusy(true);
    const key = wordsKey(d), sent = draftOf(key), r = await act('decision.answer', { id: d.id, version: d.version, option, ...more });
    setBusy(false);
    if (r.ok && draftOf(key) === sent && (more.text || more.comments?.length)) saveDraft(key, { comments: [], text: '' });
    return r.ok;
  };
  return { busy, answer };
}
const dropWords = (d: Decision) => (d.taskId
  ? { title: 'Leave this task out?', about: 'It is not merged, and nobody works on it any more. The branch is kept for 14 days.', yes: 'Leave it out', danger: true }
  : { title: 'Cancel this job?', about: 'Nothing is built. What was said about it stays in the job.', yes: 'Cancel the job', danger: true });
