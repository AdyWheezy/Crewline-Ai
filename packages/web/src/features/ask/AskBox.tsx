import { IconPaperclip, IconSelector, IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react';
import { attach, type Attached } from '../../lib/files.ts';
import { bytes, isMac } from '../../lib/format.ts';
import { cx } from '../../lib/cx.ts';
import { act } from '../../state/act.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { setPrefs, type Prefs } from '../../state/prefs.ts';
import { crew, projects } from '../../state/select.ts';
import { toast } from '../../state/toast.ts';
import { Button } from '../../ui/Button.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { Kbd } from '../../ui/Kbd.tsx';
import { Menu, MenuChoices, type Choice } from '../../ui/Menu.tsx';
import { Grow } from '../../ui/TextField.tsx';
import { draft, saveDraft } from './draft.ts';

const PLAN: (Choice<Prefs['planMode']> & { short: string })[] = [
  { value: 'auto', short: 'Plan if needed', label: 'Plan if it needs one', hint: 'Small things start right away' },
  { value: 'always', short: 'Show me the plan', label: 'Always show me the plan', hint: 'Nothing starts until you say so' },
  { value: 'never', short: 'Start right away', label: 'Start right away', hint: 'One task, no plan' },
];

/** Where all work begins. One line until you write in it; then it shows where the work goes, who does it and whether you see a plan first. */
export function AskBox({ large, start = '', onMade, projectId, placeholder }: { /** In a project's chat: the work goes there, and there is nothing to pick. */ projectId?: string; placeholder?: string; /** For an empty screen: always open. */ large?: boolean; start?: string; /** Where there is room beside the list, it shows the job that was just asked for, and not the one before it. */ onMade?: (jobId: string) => void }) {
  const [text, setText] = useState(() => draft() || start), [files, setFiles] = useState<Attached[]>([]), [open, setOpen] = useState(!!large || !!text);
  const [builder, setBuilder] = useState(''), [over, setOver] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null), form = useRef<HTMLFormElement>(null), picker = useRef<HTMLInputElement>(null);
  const list = useApp((s) => projects(s.data)), chosen = usePrefs((p) => p.projectId), plan = usePrefs((p) => p.planMode);
  const [asked, setAsked] = useState<string | null>(null);
  const project = list.find((p) => p.id === (projectId ?? chosen ?? asked)) ?? [...list].sort((a, b) => b.jobCount - a.jobCount)[0];
  const everyone = useApp((s) => crew(s.data)), builders = everyone.filter((a) => a.role === 'builder' && !a.paused), usual = everyone.find((a) => a.id === project?.builderId)?.name;
  const engines = useApp((s) => s.data.engine), engine = (id: string): string => Object.values(engines).find((e) => e.engine === id)?.label ?? id;
  useEffect(() => { if (start) { setText(start); box.current?.focus(); } }, [start]);
  useEffect(() => { saveDraft(text); }, [text]);
  useEffect(() => { if (over) setOpen(true); }, [over]);

  // Closing on blur would move the page under a click that has already started, so it waits for the click to finish.
  useEffect(() => {
    if (!open || large) return;
    const settle = (): void => { if (!form.current?.contains(document.activeElement) && !document.querySelector('[role=menu]') && !text.trim() && !files.length) setOpen(false); };
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Tab') setTimeout(settle, 0); };
    document.addEventListener('click', settle); document.addEventListener('keyup', onKey);
    return () => { document.removeEventListener('click', settle); document.removeEventListener('keyup', onKey); };
  }, [open, large, text, files.length]);

  if (!project) return null;
  const add = async (picked: Iterable<File>): Promise<void> => {
    const { added, problem } = await attach([...picked], files.length);
    if (added.length) { setOpen(true); setFiles((had) => [...had, ...added]); }
    if (problem) toast(problem, { tone: 'problem' });
  };
  const send = async (): Promise<void> => {
    const ask = text.trim();
    if (!ask) { box.current?.focus(); return; }
    const kept = files, at = location.href;
    setText(''); setFiles([]); saveDraft('');
    // The large box goes away with the first job. Whoever works with the keyboard goes on from the page itself.
    if (large) setTimeout(() => { if (document.activeElement === document.body) document.getElementById('main')?.focus({ preventScroll: true }); }, 100); else box.current?.focus();
    const made = await act('job.create', { projectId: project.id, ask, planMode: plan, builderId: builder || undefined, attachments: kept.map(({ name, mime, data }) => ({ name, mime, data })) });
    if (!made.ok) { setText((now) => now || ask); setFiles(kept); setOpen(true); return; }
    const job = made.value;
    // Not for somebody who went to look at something else in the meantime.
    if (location.href === at) onMade?.(job.id);
    toast(`${project.key}-${job.num} is under way`, { undo: () => void act('job.drop', { id: job.id }).then((r) => { if (r.ok) { toast('Taken back'); setText((now) => now || ask); setOpen(true); } }) });
  };
  const paste = (e: ClipboardEvent): void => { if (e.clipboardData.files.length) { e.preventDefault(); void add(e.clipboardData.files); } };
  const drop = (e: DragEvent): void => { e.preventDefault(); setOver(false); void add(e.dataTransfer.files); };

  return (
    <form ref={form} onSubmit={(e) => { e.preventDefault(); void send(); }} onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!form.current?.contains(e.relatedTarget as Node)) setOver(false); }} onDrop={drop}
      className={cx('relative rounded-card border border-line-strong bg-sheet has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-link', over && 'outline-2 outline-link')}>
      <Grow ref={box} data-ask="" value={text} aria-label={`What do you want done in ${project.name}?`} placeholder={over ? 'Drop it here' : placeholder ?? 'What do you want done?'} minRows={large ? 3 : open ? 2 : 1} maxRows={14}
        onChange={(e) => setText(e.target.value)} onFocus={() => setOpen(true)} onPaste={paste}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } else if (e.key === 'Escape') { e.currentTarget.blur(); if (!text.trim() && !files.length && !large) setOpen(false); } }}
        className={cx('bg-transparent px-3 outline-none', open ? 'pt-2.5 pb-1 text-read' : 'py-3 pr-11 text-ui')} />
      {!open && <Kbd keys="C" className="pointer-events-none absolute top-3 right-3 pointer-coarse:hidden" />}
      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-3 pt-1 pb-2">
          {files.map((f) => (
            <li key={f.key} className="flex h-10 items-center gap-2 rounded-control border bg-sunk pr-1 pl-1.5 text-small">
              {f.preview ? <img src={f.preview} alt="" className="size-7 rounded-control object-cover" /> : <IconPaperclip size={16} className="mx-1 text-ink-3" />}
              <span className="max-w-40 truncate">{f.name}</span><span className="text-ink-3">{bytes(f.size)}</span>
              <IconButton size="sm" label={`Take out ${f.name}`} onClick={() => setFiles(files.filter((x) => x !== f))}><IconX size={14} /></IconButton>
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-1.5 pb-1.5">
          {list.length > 1 && !projectId && <Pick label="Project" shown={project.name}><MenuChoices label="Project" value={project.id} onChange={(id) => (chosen ? setPrefs({ projectId: id }) : setAsked(id))} choices={list.map((p) => ({ value: p.id, label: p.name }))} /></Pick>}
          <Pick label="Plan" shown={PLAN.find((p) => p.value === plan)!.short}><MenuChoices label="Plan" value={plan} onChange={(planMode) => setPrefs({ planMode })} choices={PLAN} /></Pick>
          {builders.length > 0 && <Pick label="Who builds it" shown={builders.find((b) => b.id === builder)?.name ?? 'Usual builder'}>
            <MenuChoices label="Who builds it" value={builder} onChange={setBuilder} choices={[{ value: '', label: 'Usual builder', hint: usual }, ...builders.map((b) => ({ value: b.id, label: b.name, hint: [engine(b.engine), b.model].filter(Boolean).join(', ') }))]} />
          </Pick>}
          <IconButton size="sm" label="Add pictures or files" onClick={() => picker.current?.click()}><IconPaperclip size={16} /></IconButton>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void add(e.target.files ?? []); e.target.value = ''; }} />
          <span className="flex-1" />
          <Button type="submit" look="main" size="sm" aria-keyshortcuts={isMac() ? 'Meta+Enter' : 'Control+Enter'} disabled={!text.trim()} className="gap-2">Ask<Kbd keys="mod+Enter" onDark className="h-4.5 pointer-coarse:hidden" /></Button>
        </div>
      )}
    </form>
  );
}
const Pick = ({ label, shown, children }: { label: string; shown: string; children: ReactNode }) => (
  <Menu trigger={<button type="button" aria-label={`${label}: ${shown}`} className="flex h-7 items-center gap-1 rounded-control px-1.5 text-small text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:min-h-11">{shown}<IconSelector size={12} className="text-ink-3" /></button>}>{children}</Menu>
);
