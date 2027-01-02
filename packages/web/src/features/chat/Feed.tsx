import type { Attachment, Decision, Message, State } from '@crewline/protocol';
import { IconPaperclip } from '@tabler/icons-react';
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { fileUrl } from '../../lib/api.ts';
import { bytes, firstLine } from '../../lib/format.ts';
import { clock, count } from '../../lib/time.ts';
import { to, type JobTab } from '../../routes.ts';
import { act } from '../../state/act.ts';
import { isSending } from '../../state/guess.ts';
import { useApp, useJobRows, useTold } from '../../state/hooks.ts';
import { decisionLine, jobKey, jobLine } from '../../state/say.ts';
import { memo as remember, tasksOf } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { EmptyLine, Skeleton } from '../../ui/Quiet.tsx';
import { StateMark, type Mark as StateLook } from '../../ui/StateMark.tsx';
import { useAnswer } from '../job/bar/answer.ts';
import { useEvidence, useReviews } from '../job/review/evidence.ts';
import { decidedLine, flagWords } from '../job/words.ts';
import { DecideInline } from '../now/DecideInline.tsx';
import { feedOf, runWord, type FeedItem } from './feed.ts';
import { Avatar, Mark, TaskRow, tint, useHue, useRoleLine } from './parts.tsx';
import { Term } from './Term.tsx';

const feeds = new Map<string, (s: State) => FeedItem[]>();
const feedFor = (projectId: string): ((s: State) => FeedItem[]) => {
  if (!feeds.has(projectId)) feeds.set(projectId, remember((s) => [s.job, s.message, s.run, s.decision, s.task] as const, (job, message, run, decision, task) => feedOf({ job, message, run, decision, task }, projectId)));
  return feeds.get(projectId)!;
};
// What draws headings, lists and code is fetched beside the page. Until it is here, the words show as they were written.
const Rich = lazy(() => import('../../ui/Markdown.tsx').then((m) => ({ default: m.Markdown })));
const Markdown = ({ text, small, className }: { text: string; small?: boolean; className?: string }) => <Suspense fallback={<p className={`${className ?? ''} ${small ? 'text-ui' : 'text-read'} whitespace-pre-line`}>{text}</p>}><Rich text={text} small={small} className={className} /></Suspense>;
const CARD = 'mt-2 max-w-165 overflow-hidden rounded-card border bg-sheet';
const NEEDS = 'border-[color-mix(in_srgb,var(--you)_55%,var(--line))] shadow-[0_8px_40px_-14px_color-mix(in_srgb,var(--you)_45%,transparent)]';
const day = (at: string): string => new Date(at).toDateString();
const dayWords = (at: string): string => {
  const d = new Date(at), today = new Date(), yesterday = new Date(Date.now() - 86_400_000);
  return d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === yesterday.toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
};

/** A project's chat: what was asked, what the crew said and is doing, and what waits for a person, in the order it happened. */
export function Feed({ projectId, loading, more, older }: { projectId: string; loading: boolean; more: boolean; older: () => void }) {
  const items = useApp((s) => feedFor(projectId)(s.data)), box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), atEnd = useRef(true);
  // Opens at the end and stays there while you are there, whatever makes it longer: new words, a card that fills in, a narrower column.
  const follow = useCallback(() => { const b = box.current; if (b && atEnd.current) b.scrollTop = b.scrollHeight; }, []);
  useLayoutEffect(follow, [items, follow]);
  useEffect(() => {
    if (!inner.current) return;
    const seen = new ResizeObserver(follow);
    seen.observe(inner.current);
    return () => seen.disconnect();
  }, [follow]);
  return (
    <div ref={box} data-feed="" onScroll={(e) => { const b = e.currentTarget; atEnd.current = b.scrollHeight - b.clientHeight - b.scrollTop < 120; }} className="min-h-0 flex-1 overflow-y-auto px-6 max-sm:px-4">
      <div ref={inner} className="pt-2 pb-3">
      {more && <p className="py-2 text-center"><button type="button" onClick={older} className="text-small text-link underline underline-offset-2 pointer-coarse:min-h-11">Show earlier messages</button></p>}
      {loading && !items.length ? <Skeleton lines={4} label="Opening the chat" /> : !items.length && <EmptyLine>Nothing has been asked for here yet. Write what you want done below.</EmptyLine>}
      {items.map((x, i) => {
        const before = items[i - 1], fresh = !before || day(before.at) !== day(x.at), other = x.kind !== 'ask' && !!x.jobId && before?.jobId !== x.jobId;
        return (
          <div key={x.key}>
            {fresh && <p className="my-1.5 flex items-center gap-3 text-small text-ink-3 before:h-px before:flex-1 before:bg-line before:content-[''] after:h-px after:flex-1 after:bg-line after:content-['']">{dayWords(x.at)}</p>}
            {x.kind === 'ask' ? <Asked jobId={x.jobId} tasks={x.tasks} /> : x.kind === 'message' ? <Wrote id={x.id} tasks={x.tasks} named={other} /> : x.kind === 'run' ? <Working id={x.id} named={other} /> : <Needs id={x.id} named={other} />}
          </div>
        );
      })}
      </div>
    </div>
  );
}

function Said({ avatar, name, role, at, job, children }: { avatar: ReactNode; name: string; role?: string | null; at: string; job?: ReactNode; children: ReactNode }) {
  return (
    <article className="come flex gap-3 py-2.5">
      {avatar}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline gap-x-2"><strong className="text-[15px]">{name}</strong>{role && <span className="text-small text-ink-3">{role}</span>}<time dateTime={at} className="num text-key text-ink-3">{clock(at)}</time>{job}</p>
        {children}
      </div>
    </article>
  );
}
/** Which job something belongs to. Said only where the job is not the one just above. */
function InJob({ jobId, title }: { jobId: string; title?: boolean }) {
  const key = useApp((s) => { const j = s.data.job[jobId]; return j ? jobKey(s.data, j) : ''; }), name = useApp((s) => s.data.job[jobId]?.title);
  if (!key) return null;
  return <Link href={to.job(jobId)} aria-label={name ? `${key}: ${firstLine(name, 80)}` : key} className="flex min-w-0 items-baseline gap-1.5 rounded-control text-small text-ink-3 hover:text-ink"><code className="rounded-[4px] bg-raised px-1.5 text-ink-2">{key}</code>{title && name && <span className="truncate">{firstLine(name, 60)}</span>}</Link>;
}
function Files({ files }: { files: readonly Attachment[] }) {
  if (!files.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-2">{files.map((f) => {
      const url = fileUrl(f.id);
      return <li key={f.id}>{/^image\/(png|jpeg|gif|webp|avif)$/.test(f.mime) ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={f.name} loading="lazy" className="max-h-44 max-w-full rounded-control border" /></a>
        : <a href={url} download={f.name} className="flex h-9 items-center gap-2 rounded-control border px-2.5 text-small hover:bg-hover"><IconPaperclip size={14} className="text-ink-3" />{f.name}<span className="text-ink-3">{bytes(f.size)}</span></a>}</li>;
    })}</ul>
  );
}

/** The tasks of a job, live: who has each one and how far it is. */
function Tasks({ jobId }: { jobId: string }) {
  const tasks = useApp((s) => tasksOf(s.data, jobId)), plan = useApp((s) => s.data.job[jobId]?.plan), [, go] = useLocation(), live = tasks.filter((t) => t.phase !== 'dropped');
  if (live.length) return <div className={CARD}>{live.map((t) => <TaskRow key={t.id} task={t} href={to.job(jobId, null, { task: t.id })} onOpen={go} />)}</div>;
  if (!plan) return null;
  return <div className={CARD}>{plan.tasks.map((t) => <div key={t.key} className="flex min-h-10 items-center gap-2.5 border-t px-3 py-1.5 first:border-t-0"><span className="min-w-0 flex-1 truncate">{t.title}</span><span className="text-small text-ink-3">planned</span></div>)}</div>;
}

const Asked = memo(function Asked({ jobId, tasks }: { jobId: string; tasks: boolean }) {
  const job = useApp((s) => s.data.job[jobId]), mine = useApp((s) => !!job && job.ownerId === s.me?.id), owner = useApp((s) => (job ? s.data.member[job.ownerId]?.name : undefined));
  const line = useTold((s, now) => (job ? jobLine(s.data, job, now, s.me?.id).text : ''));
  if (!job) return null;
  const sending = isSending(job), name = mine ? 'You' : owner ?? 'Someone';
  return (
    <Said avatar={<Avatar name={mine ? 'You' : name} size="lg" />} name={name} at={job.createdAt} job={!sending && <InJob jobId={jobId} />}>
      <p className="max-w-[72ch] text-read whitespace-pre-line">{job.ask}</p>
      <Files files={job.attachments} />
      {tasks && <Tasks jobId={jobId} />}
      <p className="mt-1 text-small text-ink-3">{sending ? 'Sending' : <>{line} <Link href={to.job(jobId)} aria-label={`Open ${firstLine(job.title || job.ask, 80)}`} className="ml-1 rounded-control text-link underline underline-offset-2">Open</Link></>}</p>
    </Said>
  );
});

const Wrote = memo(function Wrote({ id, tasks, named }: { id: string; tasks: boolean; named: boolean }) {
  const m = useApp((s) => s.data.message[id]) as Message | undefined, agent = m?.from.kind === 'agent' ? m.from.id : null, hue = useHue(agent), role = useRoleLine(agent), me = useApp((s) => m?.from.id === s.me?.id);
  if (!m) return null;
  const job = named ? <InJob jobId={m.jobId} title /> : null;
  if (m.from.kind === 'system') return <div className="flex gap-3 py-1.5 text-small text-ink-2"><span className="flex w-9 shrink-0 justify-center pt-0.5"><Mark size={18} /></span><div className="min-w-0 flex-1">{job}<Markdown small text={m.text} className="max-w-[80ch]" /></div><time dateTime={m.createdAt} className="num shrink-0 text-key text-ink-3">{clock(m.createdAt)}</time></div>;
  const name = me ? 'You' : m.from.name;
  return (
    <Said avatar={<Avatar name={name} hue={agent ? hue : null} size="lg" />} name={name} role={role} at={m.createdAt} job={job}>
      {m.from.kind === 'person' ? <p className="max-w-[72ch] text-read whitespace-pre-line">{m.text}</p> : <Markdown text={tasks ? m.text.split(/\n\n(?=1\. )/)[0]! : m.text} className="max-w-[72ch]" />}
      <Files files={m.attachments} />
      {tasks && <Tasks jobId={m.jobId} />}
    </Said>
  );
});

/** An agent at work: what it is on, and its last few lines as they happen. Gone from the chat when the run ends; what it hands in is said as a message. */
const Working = memo(function Working({ id, named }: { id: string; named: boolean }) {
  const run = useApp((s) => s.data.run[id]), task = useApp((s) => (run?.taskId ? s.data.task[run.taskId] : undefined)), title = useApp((s) => (run ? s.data.job[run.jobId]?.title : undefined));
  const hue = useHue(run?.agentId), role = useRoleLine(run?.agentId), can = useCan('member'), [, go] = useLocation();
  if (!run) return null;
  const word = runWord(run), stop = async (): Promise<void> => {
    if (task && await confirm({ title: `Stop ${run.agentName}?`, about: 'Its work so far is kept, and you can start the task again.', yes: 'Stop', danger: true })) void act('task.stop', { id: task.id });
  };
  return (
    <Said avatar={<Avatar name={run.agentName} hue={hue} size="lg" />} name={run.agentName} role={role} at={run.startedAt ?? run.createdAt} job={named && <InJob jobId={run.jobId} title />}>
      {task?.activity && <p className="max-w-[72ch] text-read">{task.activity}</p>}
      <div style={tint(hue)} className={`${CARD} border-[color-mix(in_srgb,var(--c)_38%,var(--line))] shadow-[0_8px_40px_-12px_color-mix(in_srgb,var(--c)_30%,transparent)]`}>
        <div className="flex h-9.5 items-center gap-2.5 border-b px-3 text-small"><i className="beat" /><strong>{word.charAt(0).toUpperCase()}{word.slice(1)} now</strong><span className="min-w-0 flex-1 truncate text-ink-2">{task?.title ?? title}</span>{task?.branch && <code className="truncate text-ink-3 max-sm:hidden">{task.branch}</code>}</div>
        <Term runId={id} rows={6} hue={hue} className="px-3.5" />
        <div className="flex gap-2 border-t px-3 py-2.5"><Button size="sm" onClick={() => go(to.job(run.jobId, 'work', { task: run.taskId }))}>Open the work</Button>{can && task && run.kind === 'build' && <Button size="sm" onClick={() => void stop()}>Stop</Button>}</div>
      </div>
    </Said>
  );
});

/** Something that waits for a person, asked in the chat with the answers right there. Once answered it is one line. */
const Needs = memo(function Needs({ id, named }: { id: string; named: boolean }) {
  const d = useApp((s) => s.data.decision[id]), run = useApp((s) => (d?.runId ? s.data.run[d.runId] : undefined)), hue = useHue(run?.agentId), role = useRoleLine(run?.agentId);
  const line = useApp((s) => (d ? decisionLine(s.data, d) : '')), told = useApp((s) => (d?.status === 'answered' ? decidedLine(s.data, d, s.me?.id) : '')), can = useCan('member');
  if (!d) return null;
  if (d.status === 'answered') {
    const words = d.answer?.text?.trim();
    return <div className="flex gap-3 py-1.5 text-small text-ink-2"><span className="flex w-9 shrink-0 justify-center pt-1"><StateMark mark="pass" /></span><div className="min-w-0 flex-1"><p>{told}</p>{words && <p className="mt-0.5 max-w-[72ch] text-ui whitespace-pre-line text-ink">{words}</p>}</div><time dateTime={d.answer!.at} className="num shrink-0 text-key text-ink-3">{clock(d.answer!.at)}</time></div>;
  }
  return (
    <Said avatar={run ? <Avatar name={run.agentName} hue={hue} size="lg" /> : <span className="grid size-9 shrink-0 place-items-center"><Mark size={30} /></span>} name={run?.agentName ?? 'Crewline'} role={role} at={d.createdAt} job={d.jobId && <InJob jobId={d.jobId} title={named} />}>
      <p data-needs-line="" className="max-w-[72ch] text-read"><span className="mr-1.5 rounded-[4px] bg-you-wash px-1 font-mid text-you-text">{can ? '@You' : 'Waiting'}</span>{line}</p>
      {!can ? <p className="mt-1 text-small text-ink-3">This waits for someone who may decide.</p>
        : d.kind === 'land' ? <Land d={d} /> : <div data-decide="" className={`${CARD} ${NEEDS} pt-3`}><DecideInline id={d.id} plain /></div>}
    </Said>
  );
});

const LOOK: Record<string, StateLook> = { shown: 'pass', not_shown: 'waiting', broken: 'fail' };
/** Merge, with what shows that it works beside the button. The button is for exactly the work these rows are about. */
function Land({ d }: { d: Decision }) {
  const rows = useJobRows(d.jobId), [, go] = useLocation(), { busy, answer } = useAnswer(d), away = useApp((s) => s.link === 'lost');
  const c = useApp((s) => (d.candidateId ? s.data.candidate[d.candidateId] ?? null : null)), task = useApp((s) => (d.taskId ? s.data.task[d.taskId] : undefined)), project = useApp((s) => s.data.project[d.projectId]);
  const proof = useEvidence(c), review = useReviews(c?.id)[0];
  const exact = !!c && !c.voided && task?.candidateId === c.id, into = project?.defaultBranch ?? 'main';
  const why = !exact ? 'Newer work came in. Open the review to see it.' : project?.frozenReason ? `Merging is stopped in ${project.name}` : rows.loading ? 'The results are still loading' : away ? "Crewline can't be reached right now" : null;
  const open = (tab: JobTab): void => go(to.job(d.jobId!, tab, { task: d.taskId }));
  return (
    <div data-decide="" className={`${CARD} ${NEEDS}`}>
      <div className="flex min-h-9.5 flex-wrap items-center gap-x-2.5 border-b px-3 text-small"><strong className="text-you-text">Ready to merge</strong><span className="flex-1" />
        {c && <><code className="text-ink-3">{c.headSha.slice(0, 7)}</code><code className="text-pass">+{c.added}</code><code className="text-fail">−{c.removed}</code><span className="text-ink-3">{count(c.files.length, 'file')}</span></>}</div>
      <ul className="px-3 py-1.5">
        {proof.map((r) => <li key={r.criterion.id} className="flex items-baseline gap-2.5 py-1"><StateMark mark={LOOK[r.state]!} /><span className="min-w-0 flex-1">{r.criterion.text}<span className="block text-small text-ink-3">{r.why}</span></span></li>)}
        {review?.status === 'done' && <li className="flex items-baseline gap-2.5 py-1"><StateMark mark={review.verdict === 'clear' ? 'pass' : 'fail'} /><span>{review.reviewerName} read the change and {review.verdict === 'clear' ? 'found nothing in the way' : 'found something in the way'}</span></li>}
        {c && flagWords(c).map((w) => <li key={w} className="flex items-baseline gap-2.5 py-1"><StateMark mark="you" /><span>{w}</span></li>)}
        {!proof.length && (rows.loading ? <li className="py-1 text-ink-3">Loading what shows that it works</li> : <li className="py-1 text-ink-3">Nothing was written down that could be shown to work.</li>)}
      </ul>
      <div className="flex flex-wrap gap-2 border-t px-3 py-2.5">
        <Button look="you" busy={busy} why={why} onClick={() => void answer('merge', { candidateId: c!.id })}>{project?.landing === 'pull_request' ? 'Open pull request' : `Merge into ${into}`}</Button>
        <Button onClick={() => open('changes')}>See the changes</Button><Button onClick={() => open('review')}>Open the review</Button>
      </div>
    </div>
  );
}
