import type { FileDiff, FileState } from '@crewline/protocol';
import { IconChevronRight, IconMessagePlus } from '@tabler/icons-react';
import { Component, lazy, memo, Suspense, type ReactNode } from 'react';
import { cx } from '../../../lib/cx.ts';
import { count } from '../../../lib/time.ts';
import { CopyButton } from '../../../ui/CodeBlock.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import type { CodeProps } from './CodeDiff.tsx';
import type { LineNote } from './notes.ts';
import { NoteForm, NoteText } from './Notes.tsx';
import PlainCode from './PlainCode.tsx';
import { Size } from './Size.tsx';

// The viewer is by far the heaviest thing in the app, so it comes only when somebody reads a change.
const viewer = import.meta.glob('./CodeDiff.tsx') as Record<string, () => Promise<typeof import('./CodeDiff.tsx')>>;
export const loadViewer = viewer['./CodeDiff.tsx']!;
const CodeDiff = lazy(() => loadViewer().catch(() => ({ default: PlainCode })));

class OrPlain extends Component<{ code: CodeProps; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  override render(): ReactNode { return this.state.failed ? <PlainCode {...this.props.code} /> : this.props.children; }
}

/** Agents often write a label. Beside their name it has to read as something they said. */
export const sentence = (t: string): string => { const s = t.trim(); return !s || /[.!?…]$/.test(s) ? s : `${s}.`; };

const CHANGE: Record<FileState, string> = { added: 'New', modified: '', deleted: 'Deleted', renamed: 'Renamed' };
export interface PaneProps {
  file: FileDiff; /** What the builder said about this file, and who that is. */ why?: string; by?: string; open: boolean; viewed: boolean; split: boolean; wrap: boolean;
  notes: LineNote[]; /** The line somebody is writing about now. `null` is the file as a whole. */ writing: { line: number | null; removed?: number } | undefined;
  onOpen: (path: string, open: boolean) => void; onViewed: (path: string, viewed: boolean) => void;
  /** Missing when nobody is being asked about this work, so there is nobody to send a note with. */
  onWrite?: (path: string, at: { line: number | null; removed?: number } | null) => void; onSave: (path: string, text: string, line: number | null) => void; onChange: (id: number, text: string) => void; onDrop: (id: number) => void;
}

/** One file: its name, how much changed, and the change itself when it's open. */
export const FilePane = memo(function FilePane(p: PaneProps) {
  const { file: f, writing } = p, at = f.path.lastIndexOf('/') + 1, whole = p.notes.filter((n) => n.line === null);
  const marked = [...new Set([...p.notes.flatMap((n) => (n.line === null ? [] : [n.line])), ...(writing?.line ? [writing.line] : [])])];
  const form = <NoteForm about={writing?.removed ? `Removed line ${writing.removed}` : writing?.line ? `Line ${writing.line}` : 'The whole file'} askLine={writing?.line === null && !writing.removed} onSave={(text, line) => p.onSave(f.path, writing?.removed ? `About the removed line ${writing.removed}: ${text}` : text, writing?.line ?? line)} onClose={() => p.onWrite?.(f.path, null)} />;
  const text = (n: LineNote): ReactNode => <NoteText key={n.id} note={n} onChange={p.onChange} onDrop={p.onDrop} />;
  const under = (line: number): ReactNode => <div className="flex flex-col gap-2 border-y bg-sunk px-3 py-2 font-sans text-ui whitespace-normal">{p.notes.filter((n) => n.line === line).map(text)}{writing?.line === line && form}</div>;
  const code: CodeProps | null = f.patch === null ? null : { patch: f.patch, split: p.split, wrap: p.wrap, marked, under, ...(p.onWrite ? { onLine: (line, removed) => p.onWrite!(f.path, removed ? { line: null, removed: line } : { line }) } : {}) };
  return (
    <section data-file={f.path} aria-label={f.path} className="mb-3 scroll-mt-[calc(var(--tabs)+var(--tools))] border bg-sheet">
      <div className={cx('sticky top-[calc(var(--tabs)+var(--tools))] z-10 flex min-h-9 items-center gap-2 bg-sunk pr-2 pointer-coarse:min-h-11', p.open && 'border-b')}>
        <h3 className="min-w-0 flex-1 font-normal">
          <button type="button" aria-expanded={p.open} onClick={() => p.onOpen(f.path, !p.open)} className="flex w-full min-w-0 items-center gap-1.5 py-1.5 pl-2 text-left focus-visible:-outline-offset-2 pointer-coarse:min-h-11">
            <IconChevronRight size={14} className={cx('shrink-0 text-ink-3 transition-transform', p.open && 'rotate-90')} />
            <span className={cx('min-w-0 font-mono text-code', p.viewed && 'text-ink-3')}><span className="text-ink-3 @max-[560px]:hidden">{f.path.slice(0, at)}</span>{f.path.slice(at)}</span>
            {CHANGE[f.change] && <span className="shrink-0 text-small text-ink-3">{f.change === 'renamed' && f.oldPath ? <>was <code className="@max-[560px]:hidden">{f.oldPath}</code><code className="@min-[560px]:hidden">{f.oldPath.split('/').at(-1)}</code></> : CHANGE[f.change]}</span>}
          </button>
        </h3>
        <span className="font-mono text-code"><Size added={f.added} removed={f.removed} /></span>
        <span className="flex items-center max-sm:hidden"><CopyButton text={f.path} label="Copy the path" /></span>
        {p.onWrite && <IconButton size="sm" label="Write a note about this file" onClick={() => { p.onOpen(f.path, true); p.onWrite!(f.path, { line: null }); }}><IconMessagePlus size={16} /></IconButton>}
        <label className="flex items-center gap-1.5 text-small text-ink-2 pointer-coarse:min-h-11"><input type="checkbox" checked={p.viewed} onChange={(e) => p.onViewed(f.path, e.target.checked)} className="size-3.5 accent-(--act)" />Viewed</label>
      </div>
      {p.open && (
        <>
          {p.why && <p className="border-b px-3 py-2 text-ink-2"><span className="font-mid text-ink">{p.by ?? 'The agent'}</span> says: {sentence(p.why)}</p>}
          {(whole.length > 0 || (writing && writing.line === null)) && <div className="flex flex-col gap-2 border-b bg-sunk px-3 py-2">{whole.map(text)}{writing?.line === null && form}</div>}
          {code ? <OrPlain key={f.patch} code={code}><Suspense fallback={<div style={{ height: Math.min(600, (f.added + f.removed + 6) * 20) }} />}><CodeDiff {...code} /></Suspense></OrPlain>
            : <p className="px-3 py-3 text-ink-3">{f.binary ? "This isn't text, so there's nothing to show." : f.added + f.removed === 0 ? 'Only the name changed.' : `Too large to show here: ${count(f.added + f.removed, 'line')}. Take over the work to read it on your computer.`}</p>}
        </>
      )}
    </section>
  );
});
