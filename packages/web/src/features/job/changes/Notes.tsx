import { useEffect, useRef, useState } from 'react';
import { cx } from '../../../lib/cx.ts';
import { Button } from '../../../ui/Button.tsx';
import { FIELD, Grow } from '../../../ui/TextField.tsx';
import type { LineNote } from './notes.ts';

/** A note on a line. It is kept until everything goes to the agent together. */
export function NoteForm({ about, start = '', askLine, onSave, onClose }: { about: string; start?: string; /** Lets somebody without a mouse say which line it is about. */ askLine?: boolean; onSave: (text: string, line: number | null) => void; onClose: () => void }) {
  const [text, setText] = useState(start), [line, setLine] = useState(''), box = useRef<HTMLTextAreaElement>(null);
  // Inside the code viewer the place for this form is made a moment after the form, and until then it can't take the keyboard.
  useEffect(() => {
    let left = 20, next = 0;
    const take = (): void => { box.current?.focus(); if (document.activeElement !== box.current && left-- > 0) next = requestAnimationFrame(take); };
    take();
    return () => cancelAnimationFrame(next);
  }, []);
  const save = (): void => { if (text.trim()) { onSave(text.trim(), /^[1-9]\d{0,6}$/.test(line) ? Number(line) : null); onClose(); } };
  return (
    <div className="flex max-w-160 flex-col gap-2">
      <Grow ref={box} aria-label={`A note. ${about}`} placeholder={`${about}: what should change?`} value={text} minRows={2} maxRows={10} maxLength={4000} onChange={(e) => setText(e.target.value)} className={cx(FIELD, 'py-1.5')}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} />
      <div className="flex items-center gap-2"><Button size="sm" look="main" disabled={!text.trim()} onClick={save}>Keep this note</Button><Button size="sm" look="quiet" onClick={onClose}>Cancel</Button>{askLine && <label className="flex items-center gap-1.5 text-small text-ink-2">Line<input inputMode="numeric" value={line} placeholder="any" onChange={(e) => setLine(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} className={cx(FIELD, 'h-7 w-16 px-2! text-small! pointer-coarse:h-11')} /></label>}<span className="text-small text-ink-3 @max-[760px]:hidden">Sent with the others when you ask for changes.</span></div>
    </div>
  );
}
export function NoteText({ note, onChange, onDrop }: { note: LineNote; onChange: (id: number, text: string) => void; onDrop: (id: number) => void }) {
  const [editing, setEditing] = useState(false);
  if (editing) return <NoteForm about="Your note" start={note.text} onSave={(t) => onChange(note.id, t)} onClose={() => setEditing(false)} />;
  return (
    <div className="flex max-w-160 items-start gap-3">
      <p className="min-w-0 flex-1 whitespace-pre-line"><strong className="mr-1.5">You</strong>{note.text}</p>
      <span className="flex shrink-0 gap-3 text-small text-ink-2"><button type="button" onClick={() => setEditing(true)} className="hover:text-ink hover:underline pointer-coarse:min-h-11">Edit</button><button type="button" onClick={() => onDrop(note.id)} className="hover:text-ink hover:underline pointer-coarse:min-h-11">Remove</button></span>
    </div>
  );
}
