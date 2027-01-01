import type { Decision } from '@crewline/protocol';
import { useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { cx } from '../../../lib/cx.ts';
import { to } from '../../../routes.ts';
import { useApp } from '../../../state/hooks.ts';
import { useWhyNot } from '../../../state/ui.ts';
import { Button } from '../../../ui/Button.tsx';
import { CodeBlock } from '../../../ui/CodeBlock.tsx';
import { Markdown } from '../../../ui/Markdown.tsx';
import { FIELD, Grow } from '../../../ui/TextField.tsx';
import { isReady } from '../../crew/engines.ts';
import { saveDraft, useDraft } from '../changes/notes.ts';
import { useView } from '../view.ts';
import { keepFocus, useAnswer, wordsKey } from './answer.ts';
import { Actions, Frame } from './Frame.tsx';
import { More } from './More.tsx';
import { Others } from './Others.tsx';

type Option = Decision['options'][number];
const ABOUT_WORDS: Partial<Record<Decision['kind'], string>> = { question: 'Or answer in your own words', permission: 'Say why, or what to do instead', stuck: 'What should it know?', dispute: 'What should happen instead?' };

/** Questions, permissions, and everything that got stuck: why it waits, the choices, and room for your own words. */
export function AnswerBar({ d }: { d: Decision }) {
  const { tab, tabs, go, focus } = useView(), key = wordsKey(d), { text } = useDraft(key), { busy, answer } = useAnswer(d);
  const [wants, setWants] = useState<Option | null>(null), [writing, setWriting] = useState(() => !!text.trim()), box = useRef<HTMLTextAreaElement>(null);
  const agent = useApp((s) => (d.runId ? s.data.run[d.runId]?.agentName : undefined) ?? s.data.agent[focus.task?.builderId ?? '']?.name);
  // Words that go along with a choice are always on screen.
  const question = d.kind === 'question', command = d.payload?.command, open = question || writing || !!wants || !!text.trim();
  // The findings themselves are on the review page, with what the builder said to them.
  const listed = d.kind === 'dispute' && tab === 'review', detail = (listed ? d.detail.split('\n\n')[0]! : command ? d.detail.replace(command, '') : d.detail).trim();
  const options = d.options.filter((o) => o.id !== 'drop'), drop = d.options.find((o) => o.id === 'drop'), advice = (o: Option): string => [question && o.id === d.suggested && !/suggest|recommend/i.test(o.hint ?? '') ? 'Suggested' : '', o.hint ?? ''].filter(Boolean).join('. '), hints = options.some((o) => !!advice(o));
  const about = question && agent ? `${agent} asks${focus.tasks.length > 1 && focus.task && d.taskId ? `, about “${focus.task.title}”` : ''}.` : focus.tasks.length > 1 && focus.task && d.taskId ? `About “${focus.task.title}”.` : null;
  // Trying again can't help while there is nothing to try it with.
  const stranded = useApp((s) => d.kind === 'environment' && !s.demo && !Object.values(s.data.engine).some(isReady)), [, visit] = useLocation();
  const whyNot = useWhyNot(), choices = options.filter((o) => o !== wants);
  const write = (o: Option | null): void => { setWants(o); setWriting(true); setTimeout(() => box.current?.focus(), 0); };
  const choose = (o: Option): void => { if (o.needsText && !text.trim()) write(o); else void answer(o.id, { text: text.trim() || undefined }); };
  const send = (): void => { if (!text.trim()) return; if (wants) void answer(wants.id, { text: text.trim() }); else if (question || !options.length) void answer('text', { text: text.trim() }); };
  const sendable = !!wants || question || !options.length;
  return (
    <Frame you label="Decide" title={d.title} about={about || focus.others.length ? <>{about}<Others /></> : null} corner={<span className="-my-1.5"><More d={d} take={!!focus.task?.candidateId} onDrop={drop && (() => void answer('drop'))} /></span>}>
      {detail && <Markdown small text={detail} className="max-h-[26dvh] shrink-0 overflow-y-auto text-ink-2" />}
      {command && <CodeBlock wrap text={command} className="shrink-0" title={<span className="font-sans text-small">{agent ?? 'The agent'} wants to run this{d.payload?.cwd ? <> in <code>{d.payload.cwd}</code></> : null}</span>} />}
      {!command && d.payload?.paths?.length ? <CodeBlock wrap text={d.payload.paths.join('\n')} className="shrink-0" title={<span className="font-sans text-small">{agent ?? 'The agent'} wants to touch</span>} /> : null}
      <Actions>
        {choices.map((o) => (
          <Button key={o.id} look={o.id === d.suggested && !wants ? 'main' : 'plain'} busy={busy} why={whyNot(d, o.id)} onClick={() => choose(o)} className={cx('max-w-full text-left whitespace-normal!', hints ? 'h-auto! min-h-9 flex-col items-start! gap-0! py-1.5' : 'h-auto! min-h-9 py-1.5')}>
            <span>{o.label}</span>{advice(o) && <span className="text-small font-normal opacity-80">{advice(o)}</span>}
          </Button>
        ))}
        {stranded && <Button onClick={() => visit(to.start('engines'))}>Get an engine going</Button>}
        {!open && d.allowText && <Button look="quiet" onClick={() => write(null)}>Add a note</Button>}
        {d.kind === 'dispute' && tab !== 'review' && tabs.includes('review') && <Button look="quiet" onClick={() => go('review')}>See what they say</Button>}
      </Actions>
      {open && d.allowText && (
        <div className="flex shrink-0 items-end gap-2">
          <Grow ref={box} value={text} aria-label={wants ? wants.label : question ? 'Your own answer' : 'A note'} placeholder={wants || question || !options.length ? ABOUT_WORDS[d.kind] ?? 'Your answer' : 'Goes along with what you choose'} maxRows={6}
            onChange={(e) => saveDraft(key, { text: e.target.value })} className={cx(FIELD, 'flex-1 py-2 pointer-coarse:min-h-11')}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } else if (e.key === 'Escape') { e.stopPropagation(); setWants(null); setWriting(false); e.currentTarget.blur(); setTimeout(() => keepFocus('button'), 0); } }} />
          {sendable && <Button look={wants ? 'main' : 'plain'} busy={busy} disabled={!text.trim()} onClick={send}>Send</Button>}
        </div>
      )}
    </Frame>
  );
}
