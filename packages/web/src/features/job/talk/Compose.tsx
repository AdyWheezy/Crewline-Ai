import type { Message, Task } from '@crewline/protocol';
import { IconPaperclip, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { attach, type Attached } from '../../../lib/files.ts';
import { bytes, firstLine } from '../../../lib/format.ts';
import { cx } from '../../../lib/cx.ts';
import { act } from '../../../state/act.ts';
import { useApp } from '../../../state/hooks.ts';
import { engineName, engineOf, runsOf } from '../../../state/select.ts';
import { toast } from '../../../state/toast.ts';
import { Button } from '../../../ui/Button.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Kbd } from '../../../ui/Kbd.tsx';
import { Grow } from '../../../ui/TextField.tsx';
import { saveDraft, useDraft } from '../changes/notes.ts';
import { useView } from '../view.ts';

const REACHED: Record<NonNullable<Message['delivery']>, string> = { queued: "hasn't reached it yet", delivered: 'has reached it', 'next-turn': 'is read when it starts its next turn' };

/** A note to whoever works on this. It says beforehand when it will be read, and afterwards whether it was. */
export function Compose({ about }: { about: Task | null }) {
  const { job, focus, tab } = useView(), key = `say ${about?.id ?? job.id}`, { text } = useDraft(key), [files, setFiles] = useState<Attached[]>([]), [busy, setBusy] = useState(false), [sent, setSent] = useState<string | null>(null), [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null);
  const run = useApp((s) => runsOf(s.data, job.id).findLast((r) => r.status !== 'ended' && (!about || r.taskId === about.id)));
  const steers = useApp((s) => (run ? engineOf(s.data, run.engine)?.probe?.capabilities.steer !== false : false)), engine = useApp((s) => (run ? engineName(s.data, run.engine) : ''));
  const last = useApp((s) => (sent ? Object.values(s.data.message).filter((m) => m.jobId === job.id && m.from.kind === 'person' && m.text === sent).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0] : undefined));
  // Talk shows it under the message itself.
  useEffect(() => { if (tab === 'talk') setSent(null); }, [tab]);
  if (job.state === 'dropped') return null;
  // Words alone never send back what waits for a yes, so that has to be said. The bar below has the button that does.
  const d = focus.decision, waits = !run && d ? { plan: 'The plan', land: 'The work' }[d.kind as string] : undefined;
  const to = run?.agentName, name = to ?? 'the crew', closed = job.state === 'done';
  const add = async (picked: Iterable<File>): Promise<void> => { const { added, problem } = await attach([...picked], files.length); if (added.length) setFiles((had) => [...had, ...added]); if (problem) toast(problem, { tone: 'problem' }); };
  const send = async (): Promise<void> => {
    const said = text.trim();
    if (!said || busy) return;
    setBusy(true);
    const r = await act('job.say', { jobId: job.id, ...(about && focus.tasks.length > 1 ? { taskId: about.id } : {}), text: said, attachments: files.map(({ name: n, mime, data }) => ({ name: n, mime, data })) });
    setBusy(false);
    if (r.ok) { saveDraft(key, { text: '' }); setFiles([]); setSent(tab === 'work' ? said : null); }
  };
  const hint = last?.delivery ? `“${firstLine(last.text, 50)}” ${REACHED[last.delivery].replace('it', to ?? 'the agent')}.` : waits ? `${waits} stays as it is, whatever you write here. To have it changed, press “Ask for changes”.` : to ? (steers ? `${to} reads it at its next step.` : `${engine} can't be interrupted, so ${to} reads it when this turn ends.`) : closed ? 'You get an answer. Nothing is changed any more.' : 'Nobody is working right now. You get an answer, or it is read when work goes on.';
  return (
    <form ref={form} aria-label="Send a note" onSubmit={(e) => { e.preventDefault(); void send(); }} className="shrink-0 border-t bg-sheet px-8 py-2.5 max-sm:px-4"
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!form.current?.contains(e.relatedTarget as Node)) setOver(false); }} onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); }}>
      <div className={cx('rounded-control border border-line-strong bg-sheet has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-link', over && 'outline-2 outline-link')}>
        {files.length > 0 && <ul className="flex flex-wrap gap-2 px-2 pt-2">{files.map((f) => <li key={f.key} className="flex h-9 items-center gap-2 rounded-control border bg-sunk pr-1 pl-1.5 text-small">{f.preview ? <img src={f.preview} alt="" className="size-6 rounded-control object-cover" /> : <IconPaperclip size={14} className="text-ink-3" />}<span className="max-w-40 truncate">{f.name}</span><span className="text-ink-3">{bytes(f.size)}</span><IconButton size="sm" label={`Take out ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}><IconX size={14} /></IconButton></li>)}</ul>}
        <div className="flex items-end gap-1 pr-1">
          <Grow value={text} aria-label={`Write to ${name}`} placeholder={over ? 'Drop it here' : closed ? 'Ask something about this job' : `Write to ${name}`} maxRows={8} onChange={(e) => saveDraft(key, { text: e.target.value })} className="min-w-0 flex-1 bg-transparent px-3 py-2 outline-none pointer-coarse:min-h-11"
            onPaste={(e: ClipboardEvent) => { if (e.clipboardData.files.length) { e.preventDefault(); void add(e.clipboardData.files); } }}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } else if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur(); } }} />
          <span className="flex items-center gap-1 py-1"><IconButton size="sm" label="Add pictures or files" onClick={() => picker.current?.click()}><IconPaperclip size={16} /></IconButton>
            <Button type="submit" size="sm" busy={busy} disabled={!text.trim()}>Send<Kbd keys="mod+Enter" className="h-4.5 pointer-coarse:hidden @max-[560px]:hidden" /></Button></span>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void add(e.target.files ?? []); e.target.value = ''; }} />
        </div>
      </div>
      <p role="status" aria-live={last ? 'polite' : 'off'} className={cx('mt-1 text-small text-ink-3', !run && !last && 'max-sm:hidden')}>{hint}</p>
    </form>
  );
}
