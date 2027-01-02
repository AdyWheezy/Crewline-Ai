import { useId, useRef, useState } from 'react';
import { Link } from 'wouter';
import { to } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { useWhyNot } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { CodeBlock } from '../../ui/CodeBlock.tsx';
import { Menu, MenuItem } from '../../ui/Menu.tsx';
import { FIELD, Grow } from '../../ui/TextField.tsx';
import { cx } from '../../lib/cx.ts';
import { setAside } from './DecisionRow.tsx';

/** Everything needed to settle a simple decision, right where it is listed: why, the exact command, and the answers. */
export function DecideInline({ id, onClose, plain }: { id: string; onClose?: () => void; /** Inside a card of its own, which gives it its edges. */ plain?: boolean }) {
  const d = useApp((s) => s.data.decision[id]), agent = useApp((s) => (d?.runId ? s.data.run[d.runId]?.agentName : undefined));
  const [text, setText] = useState(''), [wants, setWants] = useState<string | null>(null);
  const whyNot = useWhyNot(), root = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), boxId = useId();
  if (!d) return null;
  const free = d.allowText && d.kind === 'question', writing = free || wants !== null;
  const command = d.payload?.command, detail = (command ? d.detail.replace(command, '') : d.detail).trim();
  const answer = (option: string): void => {
    root.current?.closest('li')?.querySelector<HTMLElement>('[data-row]')?.focus({ preventScroll: true });
    void act('decision.answer', { id: d.id, version: d.version, option, text: text.trim() || undefined });
  };
  /** '' is a note that goes along with whichever answer is chosen. */
  const write = (option: string): void => { setWants(option); setTimeout(() => box.current?.focus(), 0); };
  const choose = (o: (typeof d.options)[number]): void => {
    if (!o.needsText || text.trim()) { answer(o.id); return; }
    write(o.id);
  };
  const send = (): void => { if (text.trim() && wants !== '') answer(wants ?? 'text'); };
  return (
    <div ref={root} className={cx('flex flex-col gap-3', plain ? 'px-3.5 pb-3' : 'px-5 pb-4 max-sm:px-4 sm:pl-[calc(--spacing(5)+140px+--spacing(3.5))]')} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } }}>
      {detail && d.jobId && <p className="max-w-[66ch] whitespace-pre-line text-ink-2">{detail}</p>}
      {command && <CodeBlock wrap text={command} title={d.payload?.cwd ? <span className="font-sans text-small">{agent ?? 'It'} runs this in <code>{d.payload.cwd}</code></span> : undefined} />}
      <div className="flex flex-wrap gap-2">
        {d.options.map((o) => <Button key={o.id} look={o.id === d.suggested ? 'main' : 'plain'} title={o.hint} why={whyNot(d, o.id)} onClick={() => choose(o)} className="max-sm:flex-1 max-sm:whitespace-normal">{o.label}</Button>)}
      </div>
      {writing && (
        <div className="flex items-end gap-2">
          <label htmlFor={boxId} className="sr-only">{wants === '' ? 'A note' : wants ? 'What it should know' : 'Your own answer'}</label>
          <Grow id={boxId} ref={box} value={text} onChange={(e) => setText(e.target.value)} placeholder={wants === '' ? 'Goes along with your answer' : wants ? 'What should it know?' : 'Or answer in your own words'} className={cx(FIELD, 'flex-1 py-2 pointer-coarse:min-h-11')}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
          {wants !== '' && <Button disabled={!text.trim()} onClick={send}>Send</Button>}
        </div>
      )}
      <div className="-mx-2 flex flex-wrap items-center gap-1 text-small">
        {d.jobId && <Link href={to.job(d.jobId)} className="rounded-control px-2 py-1 text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:py-3.5">Open the job</Link>}
        {d.allowText && !writing && <button type="button" onClick={() => write('')} className="rounded-control px-2 py-1 text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11">Add a note</button>}
        <Menu trigger={<button type="button" className="rounded-control px-2 py-1 text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11">Set aside</button>}>
          <MenuItem keys="H" onClick={() => void setAside(d.id, null, 'Set aside until it changes')}>Until it changes</MenuItem>
          <MenuItem onClick={() => void setAside(d.id, new Date(Date.now() + 3_600_000).toISOString(), 'Set aside for an hour')}>For an hour</MenuItem>
          <MenuItem onClick={() => void setAside(d.id, tomorrow(), 'Set aside until tomorrow')}>Until tomorrow morning</MenuItem>
        </Menu>
      </div>
    </div>
  );
}
function tomorrow(): string {
  const t = new Date();
  t.setDate(t.getDate() + 1);
  t.setHours(8, 0, 0, 0);
  return t.toISOString();
}
