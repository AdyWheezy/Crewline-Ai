import type { Decision } from '@crewline/protocol';
import { IconX } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { useApp } from '../../../state/hooks.ts';
import { count } from '../../../lib/time.ts';
import { Button } from '../../../ui/Button.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Kbd } from '../../../ui/Kbd.tsx';
import { FIELD, Grow } from '../../../ui/TextField.tsx';
import { cx } from '../../../lib/cx.ts';
import { dropNote, saveDraft, useDraft } from '../changes/notes.ts';
import { useView } from '../view.ts';
import { keepFocus, useAnswer, wordsKey } from './answer.ts';
import { Frame } from './Frame.tsx';

/** One message, with every note made on a line. Nothing is sent before this. */
export function AskForChanges({ d, onClose: close }: { d: Decision; onClose: () => void }) {
  const { focus, go } = useView(), key = wordsKey(d), { comments, text } = useDraft(key), { busy, answer } = useAnswer(d), box = useRef<HTMLTextAreaElement>(null);
  const plan = d.kind === 'plan', who = useApp((s) => (plan ? 'The planner' : s.data.agent[focus.task?.builderId ?? '']?.name ?? 'The agent'));
  useEffect(() => { box.current?.focus(); }, []);
  const onClose = (): void => { close(); setTimeout(() => keepFocus('[aria-keyshortcuts=r]'), 0); };
  const ready = !!text.trim() || comments.length > 0;
  const send = async (): Promise<void> => {
    if (!ready) { box.current?.focus(); return; }
    if (await answer('changes', { text: text.trim() || undefined, ...(d.candidateId ? { candidateId: d.candidateId } : {}), comments: comments.map(({ path, line, text: t }) => ({ path, line, text: t })) })) onClose();
  };
  return (
    <Frame you label="Ask for changes" title={plan ? 'What should the plan do differently?' : 'What should change?'} about={plan ? 'The planner makes a new plan from this.' : `${who} gets it as one message, and carries on from this work.`}
      actions={<>
        <Button look="main" busy={busy} disabled={!ready} onClick={() => void send()}>{comments.length ? `Send ${count(comments.length + (text.trim() ? 1 : 0), 'note')}` : 'Send'}<Kbd keys="mod+Enter" onDark className="h-4.5 pointer-coarse:hidden" /></Button>
        <Button look="quiet" onClick={onClose}>Not now</Button>
      </>}>
      {comments.length > 0 && (
        <ul className="border-b">
          {comments.map((c) => (
            <li key={c.id} className="flex items-start gap-3 border-t py-1.5">
              <button type="button" onClick={() => go('changes', { file: c.path })} className="shrink-0 pt-0.5 text-left pointer-coarse:min-h-7 font-mono text-code text-link underline underline-offset-2 @max-[620px]:max-w-[40%]">{c.path.split('/').at(-1)}{c.line === null ? '' : `:${c.line}`}</button>
              <span className="min-w-0 flex-1 whitespace-pre-line">{c.text}</span>
              <IconButton size="sm" label="Remove this note" onClick={() => dropNote(key, c.id)}><IconX size={14} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <Grow ref={box} aria-label="Your message" value={text} minRows={2} maxRows={10} placeholder={comments.length ? 'Anything else' : plan ? 'For example: do the search service last' : 'For example: keep the old name, and add a test for refunds'} onChange={(e) => saveDraft(key, { text: e.target.value })} className={cx(FIELD, 'shrink-0 py-2')}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } else if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
    </Frame>
  );
}
