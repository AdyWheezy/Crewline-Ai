import type { Step } from '@crewline/protocol';
import { IconChevronRight } from '@tabler/icons-react';
import { memo, type ReactNode } from 'react';
import { cx } from '../../../lib/cx.ts';
import { span } from '../../../lib/time.ts';
import { CodeBlock } from '../../../ui/CodeBlock.tsx';
import { Markdown } from '../../../ui/Markdown.tsx';
import { StateMark } from '../../../ui/StateMark.tsx';
import { clean, rollText, type Line } from './logLines.ts';

const DID: Record<NonNullable<Step['tool']>, string> = { read: 'Read', edit: 'Edited', search: 'Searched', execute: 'Ran', fetch: 'Opened', mcp: 'Used', subagent: 'Asked', other: 'Used' };

/** Engines differ in whether they put the verb in front. It is said once, by us. */
const bare = (title: string): string => title.replace(/^(Read|Edit|Write|Run|Search|Fetch)(ing)?:? (?=\S)/, '');

/** One line of the log. What an agent says reads as text; what it did is one line that opens. */
export const LogRow = memo(function LogRow({ line, time, onFlip }: { line: Line; time: string | null; onFlip: (key: string) => void }) {
  const flip = (): void => onFlip(line.key);
  if (line.roll) return <Around at={time}><Opens open={line.open} onClick={flip}><span className="text-ink-2">{rollText(line.roll)}</span></Opens></Around>;
  const s = line.step, words = s.body || s.title;
  if (s.kind === 'message') return <Around at={time}><Markdown text={words} className="max-w-[72ch] py-1" /></Around>;
  if (s.kind === 'note') return <Around at={time}><p className="my-1 max-w-[72ch] border-l-2 border-ink pl-2.5 whitespace-pre-line"><strong>Note. </strong>{words}</p></Around>;
  if (s.kind === 'notice') return <Around at={time}><p className="max-w-[80ch] py-1 text-small text-ink-2">{s.title}{s.body && s.body !== s.title ? <span className="block whitespace-pre-line text-ink-3">{s.body}</span> : null}</p></Around>;
  const tool = s.kind === 'tool', bad = s.status === 'failed' || s.status === 'denied', end = [s.status === 'running' ? 'running' : s.status === 'denied' ? 'not allowed' : s.status === 'cancelled' ? 'stopped' : s.status === 'failed' ? ((s.exitCode ?? 1) > 1 ? `failed with code ${s.exitCode}` : 'failed') : '', s.ms && s.ms > 1500 ? span(s.ms) : ''].filter(Boolean).join(', ');
  const name = tool ? DID[s.tool ?? 'other'] : s.kind === 'plan' ? 'Its list' : 'Thought';
  return (
    <Around at={time}>
      <Opens open={line.open} onClick={s.body ? flip : undefined}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="w-16 shrink-0 text-ink-3">{name}</span>
          <span className={cx('min-w-0 truncate', tool ? 'font-mono text-code' : 'text-ink-2')}>{tool ? bare(s.title) : s.title}</span>
          {end && <span className={cx('flex shrink-0 items-center gap-1 text-small', bad ? 'text-fail' : 'text-ink-3')}>{bad && <StateMark mark="fail" />}{end}</span>}
        </span>
      </Opens>
      {line.open && s.body && <div className="pt-0.5 pb-2 pl-5">{tool ? <CodeBlock wrap diff={s.tool === 'edit' && /^[+-]/m.test(s.body)} text={clean(s.body).replace(/\n+$/, '')} /> : <p className="max-w-[72ch] whitespace-pre-line text-ink-2">{s.body}</p>}</div>}
    </Around>
  );
});
const Around = ({ at, children }: { at: string | null; children: ReactNode }) => (
  <div className="flex gap-3"><span className="num w-14 shrink-0 pt-1.5 text-key whitespace-nowrap text-ink-3 @max-[560px]:hidden">{at}</span><div className="min-w-0 flex-1">{children}</div></div>
);
const Opens = ({ open, onClick, children }: { open: boolean; onClick?: () => void; children: ReactNode }) => (onClick
  ? <button type="button" aria-expanded={open} onClick={onClick} className="flex min-h-7 w-full items-center gap-1.5 rounded-control pr-1 text-left hover:bg-sunk focus-visible:-outline-offset-2 pointer-coarse:min-h-11"><IconChevronRight size={14} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')} />{children}</button>
  : <div className="flex min-h-7 items-center pl-5">{children}</div>);
