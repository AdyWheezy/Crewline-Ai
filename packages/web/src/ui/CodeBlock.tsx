import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useState, type ReactNode } from 'react';
import { cx } from '../lib/cx.ts';
import { IconButton } from './IconButton.tsx';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); });
  return <IconButton size="sm" label={done ? 'Copied' : label} onClick={copy}>{done ? <IconCheck size={14} /> : <IconCopy size={14} />}</IconButton>;
}
const lineLook = (l: string): string => (l.startsWith('+') && !l.startsWith('+++') ? 'bg-pass-wash' : l.startsWith('-') && !l.startsWith('---') ? 'bg-fail-wash' : l.startsWith('@@') ? 'text-ink-3' : '');

/** A command, output or a short piece of code. `diff` colours lines that start with + and -. For whole changes, use the diff viewer. */
export function CodeBlock({ text, title, diff, wrap, tall, className }: { text: string; title?: ReactNode; diff?: boolean; wrap?: boolean; tall?: boolean; className?: string }) {
  const flow = wrap ? 'whitespace-pre-wrap' : 'whitespace-pre';
  return (
    <figure className={cx('group/code relative overflow-hidden rounded-control border bg-sunk', className)}>
      {title && <figcaption className="flex min-h-9 items-center border-b py-1 pr-10 pl-3 font-mono text-code text-ink-2 pointer-coarse:min-h-11 pointer-coarse:pr-12"><span className="min-w-0">{title}</span></figcaption>}
      <div className={cx('absolute top-1 right-1 rounded-control opacity-0 transition-opacity group-hover/code:opacity-100 focus-within:opacity-100 pointer-coarse:top-0 pointer-coarse:right-0 pointer-coarse:opacity-100', !title && 'bg-sunk')}><CopyButton text={text} /></div>
      <pre tabIndex={0} className={cx('overflow-auto py-2 focus-visible:-outline-offset-2', flow, !tall && 'max-h-96')}>
        {diff ? <code className="block w-max min-w-full">{text.split('\n').map((l, i) => <span key={i} className={cx('block px-3', lineLook(l))}>{l || ' '}</span>)}</code> : <code className="block px-3">{text}</code>}
      </pre>
    </figure>
  );
}
