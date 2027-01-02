import { face, type Criterion, type EvidenceRow, type Project, type Risk, type Task as RealTask } from '@crewline/protocol';
import { IconPlus, IconX } from '@tabler/icons-react';
import { useApp, useTold } from '../../../state/hooks.ts';
import { Button } from '../../../ui/Button.tsx';
import { IconButton } from '../../../ui/IconButton.tsx';
import { Menu, MenuItem } from '../../../ui/Menu.tsx';
import { Section } from '../../../ui/Page.tsx';
import { EmptyLine } from '../../../ui/Quiet.tsx';
import { Select } from '../../../ui/Select.tsx';
import { StateMark } from '../../../ui/StateMark.tsx';
import { cx } from '../../../lib/cx.ts';
import { list } from '../../../lib/format.ts';
import { Grow } from '../../../ui/TextField.tsx';
import { MARK } from '../TaskLine.tsx';
import { useEvidence } from '../review/evidence.ts';
import { useView } from '../view.ts';
import { taskState } from '../words.ts';
import { addTask, editTask, mayWaitFor, newLine, realOf, removeTask, setPlanDraft, stillWaitsFor, usePlanDraft, type DraftTask, type PlanDraft } from './draft.ts';

const RISK: { value: Risk; label: string; hint: string }[] = [{ value: 'low', label: 'Low risk', hint: 'May merge by itself when it is small and shown to work' }, { value: 'normal', label: 'Normal risk', hint: 'Merges as the project settings say' }, { value: 'high', label: 'High risk', hint: 'You always decide about the merge' }];
const LIMIT = 7;
/** Words you can change in place. It looks like text until you point at it. */
const WORDS = 'rounded-control border border-transparent bg-transparent -mx-[9px] px-2 py-1 hover:border-line-strong focus:border-line-strong focus:bg-raised';

/** Buttons that would turn the plan into a form show up in the task you are in. Without a mouse they are always there. */
const ONDEMAND = 'transition-opacity pointer-fine:not-group-hover/task:not-group-focus-within/task:opacity-0';

/** The plan as a document. Before the start you can change anything in it; after that it says how each part is going. */
export function PlanTab() {
  const { job, project, focus, can, go } = useView(), plan = usePlanDraft(job), open = job.state === 'plan_ready' && focus.decision?.kind === 'plan' && can;
  if (!plan || !job.plan) return <EmptyLine className="pt-5">There is no plan yet.</EmptyLine>;
  const d = plan.draft, set = (next: PlanDraft): void => setPlanDraft(job.id, next), several = d.tasks.length > 1;
  // Something the planner wanted to say that isn't part of the plan itself.
  const note = open ? focus.decision!.detail.split('\n\n').find((p) => p !== job.plan!.goal && !/^(1\. |Not part of this:)/.test(p)) : null;
  return (
    <div className="max-w-190 pt-5 pb-10">
      {job.state === 'planning' && <p className="mb-4 text-ink-2">This plan is being worked on. <button type="button" onClick={() => go('work')} className="text-link underline underline-offset-2">See how it goes</button></p>}
      {note && <p className="mb-4 max-w-[66ch] text-ink-2">{note}</p>}
      {open ? <Grow aria-label="What this is for" value={d.goal} maxLength={1000} onChange={(e) => set({ ...d, goal: e.target.value })} className={cx(WORDS, 'w-[calc(100%+--spacing(4))]! text-read')} /> : <p className="max-w-[66ch] text-read">{job.plan.goal}</p>}
      <Section title={several ? 'Tasks' : 'How we will know it works'} count={several ? d.tasks.length : undefined} className="mt-6" about={several && open ? 'Each one is built, checked and merged by itself.' : undefined}>
        <ol className={cx(several && 'border-b')}>{d.tasks.map((t, i) => <Task key={t.key} t={t} i={i} draft={d} set={open ? set : null} several={several} project={project} />)}</ol>
        {open && d.tasks.length < LIMIT && <Button size="sm" look="quiet" icon={<IconPlus size={14} />} onClick={() => set(addTask(d))} className="mt-2 -ml-2">Add a task</Button>}
      </Section>
      <Words title="Not part of this" items={job.plan.notDoing} />
      <Words title="Decided along the way" items={job.plan.decisions} />
      {job.ask.trim() !== job.title && <Section title="What was asked" className="mt-6"><p className="max-w-[66ch] whitespace-pre-line text-ink-2">{job.ask}</p></Section>}
    </div>
  );
}
const Words = ({ title, items }: { title: string; items: string[] }) => items.length ? <Section title={title} className="mt-6"><ul className="flex max-w-[66ch] list-disc flex-col gap-1 pl-5 marker:text-ink-3">{items.map((x) => <li key={x}>{x}</li>)}</ul></Section> : null;

function Task({ t, i, draft, set, several, project }: { t: DraftTask; i: number; draft: PlanDraft; set: ((d: PlanDraft) => void) | null; several: boolean; project: Project | undefined }) {
  const edit = (patch: Partial<DraftTask>): void => set?.(editTask(draft, t.key, patch)), name = (key: string): string => { const n = draft.tasks.findIndex((x) => x.key === key); return draft.tasks[n]?.title || `task ${n + 1}`; };
  const { focus } = useView(), real = set ? undefined : realOf(draft, t.key, focus.tasks), waits = set ? t.dependsOn : stillWaitsFor(draft, t, focus.tasks);
  // Only what is settled is ticked. While a task is still being worked on, its results belong to work that may be replaced.
  const work = useApp((s) => (real && ['approving', 'landing', 'done'].includes(real.phase) && real.candidateId ? s.data.candidate[real.candidateId] ?? null : null)), rows = useEvidence(work);
  const free = mayWaitFor(draft, t.key).filter((x) => !t.dependsOn.includes(x.key));
  return (
    <li className={cx('group/task flex gap-3', several && 'border-t py-3')}>
      {several && <span className="num w-4 shrink-0 pt-1 text-right text-ink-3">{i + 1}</span>}
      <div className="min-w-0 flex-1">
        {several && (
          <div className="flex items-start gap-2">
            {set ? <Grow aria-label={`Name of task ${i + 1}`} placeholder="Name of the task" value={t.title} maxLength={140} onChange={(e) => edit({ title: e.target.value.replace(/\n/g, ' ') })} className={cx(WORDS, 'flex-1 font-strong')} /> : <h3 className="flex-1 pt-1 font-strong">{t.title}</h3>}
            {set && <IconButton size="sm" label={`Take out task ${i + 1}`} onClick={() => set(removeTask(draft, t.key))} className={cx('mt-0.5', ONDEMAND)}><IconX size={14} /></IconButton>}
          </div>
        )}
        {real && focus.tasks.length > 1 && <Going task={real} />}
        {(several || t.goal !== draft.goal) && (set ? <Grow aria-label={`What task ${i + 1} is about`} placeholder="What it is about" value={t.goal} maxLength={4000} maxRows={14} onChange={(e) => edit({ goal: e.target.value })} className={cx(WORDS, 'w-[calc(100%+--spacing(4))]! text-ink-2')} /> : t.goal !== t.title && <p className="max-w-[72ch] whitespace-pre-line text-ink-2">{t.goal}</p>)}
        <ul aria-label="How we will know it works" className={several ? 'mt-1.5' : undefined}>
          {t.acceptance.map((c) => <Line key={c.id} c={c} row={rows.find((r) => r.criterion.id === c.id || r.criterion.text === c.text)} project={project} onChange={set && ((next) => edit({ acceptance: t.acceptance.map((x) => (x.id === c.id ? next : x)) }))} onDrop={set && t.acceptance.length > 1 ? () => edit({ acceptance: t.acceptance.filter((x) => x.id !== c.id) }) : null} />)}
        </ul>
        <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-1 text-small text-ink-3">
          {several && (set ? <>
            {t.dependsOn.length > 0 && <span>Waits for</span>}
            {t.dependsOn.map((k) => <span key={k} className="inline-flex h-7 items-center gap-0.5 rounded-control border pl-2 text-ink-2 pointer-coarse:h-11"><span className="max-w-52 truncate">{name(k)}</span><button type="button" aria-label={`Don't wait for ${name(k)}`} onClick={() => edit({ dependsOn: t.dependsOn.filter((x) => x !== k) })} className="flex h-full w-7 items-center justify-center hover:text-ink pointer-coarse:w-11"><IconX size={12} /></button></span>)}
          </> : waits.length > 0 && <span>Waits for {list(waits.map((k) => `“${name(k)}”`))}</span>)}
          {set ? <Select small quiet label="Risk" value={t.risk} onChange={(risk) => edit({ risk })} choices={RISK} className={cx('text-ink-3', !(several && t.dependsOn.length) && '-ml-2')} /> : t.risk === 'high' && <span>High risk</span>}
          {several && set && free.length > 0 && <Menu trigger={<Button size="sm" look="quiet" className={ONDEMAND}>{t.dependsOn.length ? 'And another' : 'Wait for another task'}</Button>}>{free.map((x) => <MenuItem key={x.key} onClick={() => edit({ dependsOn: [...t.dependsOn, x.key] })}>{name(x.key)}</MenuItem>)}</Menu>}
          {set && t.acceptance.length < 12 && <Button size="sm" look="quiet" icon={<IconPlus size={14} />} onClick={() => edit({ acceptance: [...t.acceptance, newLine(draft)] })} className={ONDEMAND}>Add a way to tell</Button>}
        </div>
      </div>
    </li>
  );
}

const proofs = (project: Project | undefined): { value: Criterion['proof']; label: string }[] => [{ value: 'test', label: 'A test shows it' }, ...(project?.checks ?? []).filter((c) => c.approvedBy).map((c) => ({ value: `check:${c.id}` as const, label: `“${c.name}” shows it` })), { value: 'person', label: 'You look at it' }];
/** One thing that has to be true at the end, and what will show it. */
function Line({ c, row, project, onChange, onDrop }: { c: Criterion; /** What was found, once the work is settled. */ row: EvidenceRow | undefined; project: Project | undefined; onChange: ((c: Criterion) => void) | null; onDrop: (() => void) | null }) {
  const shown = row?.state === 'shown', ways = proofs(project), way = ways.find((w) => w.value === c.proof);
  return (
    <li className="flex items-start gap-x-2 @max-[560px]:flex-wrap">
      <span className="flex h-6 w-3 shrink-0 items-center">{shown ? <><StateMark mark="pass" /><span className="sr-only">Shown to work: </span></> : <span aria-hidden className="h-px w-2.5 bg-line-strong" />}</span>
      {onChange ? <Grow aria-label="It works when" placeholder="It works when…" value={c.text} maxLength={500} onChange={(e) => onChange({ ...c, text: e.target.value.replace(/\n/g, ' ') })} className={cx(WORDS, 'mx-0! min-w-0 flex-1 py-0.5! px-1.5! @max-[560px]:basis-[calc(100%-2rem)]')} /> : <span className="min-w-0 flex-1 py-0.5">{c.text}</span>}
      {onChange ? <span className="flex shrink-0 items-center @max-[560px]:ml-3">
        <Select small quiet label="What shows it" value={c.proof} onChange={(proof) => onChange({ ...c, proof })} choices={way ? ways : [...ways, { value: c.proof, label: 'A check that is gone' }]} className="text-ink-3" />
        <IconButton size="sm" label="Take out this line" disabled={!onDrop} onClick={() => onDrop?.()} className={onDrop ? ONDEMAND : 'invisible'}><IconX size={14} /></IconButton>
      </span> : <span className="max-w-[55%] shrink-0 py-0.5 text-right text-small text-ink-3 @max-[560px]:ml-5 @max-[560px]:max-w-full @max-[560px]:text-left">{!row ? way?.label : shown ? row.why : 'Not shown'}</span>}
    </li>
  );
}

/** How a task of the plan is doing, once it exists. */
function Going({ task }: { task: RealTask }) {
  const { go } = useView(), line = useTold((_, now) => taskState(task, now)), you = face(task) === 'needs_you';
  return <button type="button" onClick={() => go(task.candidateId ? 'review' : 'work', { task: task.id })} className="group/go mb-0.5 flex items-center gap-1.5 text-left text-small text-ink-2 hover:text-ink pointer-coarse:min-h-11"><StateMark mark={MARK[face(task)]} /><span className={you ? 'font-mid text-ink' : undefined}>{line}</span><span aria-hidden={!you} className={cx('text-link underline underline-offset-2', !you && 'pointer-fine:not-group-hover/go:not-group-focus-visible/go:invisible')}>{you ? 'Look at it' : task.candidateId ? 'See the review' : 'See the work'}</span></button>;
}
