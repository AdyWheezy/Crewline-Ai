import type { Agent, Job, State, Task } from '@crewline/protocol';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { count } from '../../lib/time.ts';
import { to } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { jobKey, jobLine } from '../../state/say.ts';
import { crew, memo as remember, projects, tasksOf } from '../../state/select.ts';
import { useTitle } from '../../state/ui.ts';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { busyWith, runWord, stepOf, stepWord, wiresOf, type Wire } from '../chat/feed.ts';
import { Avatar, PhaseBar, ROLE, hueOf, tint, useHue, useRoleLine } from '../chat/parts.tsx';
import { Term } from '../chat/Term.tsx';

interface Joined extends Wire { hue: string }
interface Drawn extends Joined { d: string; x1: number; y1: number; x2: number; y2: number }
const busy = remember((s) => [s.run, s.decision, s.task] as const, (run, decision, task) => busyWith({ run, decision, task }));
const wires = remember((s) => [s.run, s.decision, s.task, s.agent] as const, (run, decision, task, agent): Joined[] => wiresOf({ run, decision, task, agent }).map((w) => ({ ...w, hue: w.held ? 'var(--you)' : hueOf({ agent } as State, w.from) })));

/** Who is working on what, right now: every agent's terminal on the left, every open task on the right, and a line between the two. */
export default function MapPage() {
  const agents = useApp((s) => crew(s.data)), list = useApp((s) => projects(s.data)), links = useApp((s) => wires(s.data)), working = links.filter((w) => !w.held).length;
  const box = useRef<HTMLDivElement>(null), layer = useRef<SVGGElement>(null), pulses = useRef<{ wire: string; t: number }[]>([]);
  const [drawn, setDrawn] = useState<{ lines: Drawn[]; height: number }>({ lines: [], height: 0 });
  useTitle('Live map');

  const measure = useCallback(() => {
    const b = box.current;
    if (!b) return;
    const o = b.getBoundingClientRect(), lines: Drawn[] = [];
    for (const w of links) {
      const from = b.querySelector(`[data-agent="${w.from}"]`)?.getBoundingClientRect(), row = b.querySelector(`[data-row="${w.to}"]`)?.getBoundingClientRect();
      if (!from || !row) continue;
      const x1 = from.right - o.left + b.scrollLeft, y1 = from.top + from.height / 2 - o.top + b.scrollTop, x2 = row.left - o.left + b.scrollLeft, y2 = row.top + row.height / 2 - o.top + b.scrollTop, k = (x2 - x1) * 0.55;
      lines.push({ ...w, x1, y1, x2, y2, d: `M${x1} ${y1}C${x1 + k} ${y1} ${x2 - k} ${y2} ${x2} ${y2}` });
    }
    setDrawn((was) => (was.height === b.scrollHeight && was.lines.length === lines.length && was.lines.every((l, i) => l.d === lines[i]!.d && l.hue === lines[i]!.hue && l.held === lines[i]!.held) ? was : { lines, height: b.scrollHeight }));
  }, [links]);
  // The lines follow the boxes they join, whatever moves them: new rows, a resized window, text that wraps.
  useLayoutEffect(measure);
  useEffect(() => {
    const b = box.current;
    if (!b) return;
    const seen = new ResizeObserver(measure);
    seen.observe(b);
    for (const el of b.children) seen.observe(el);
    return () => seen.disconnect();
  }, [measure]);

  // A dot of light runs down an agent's line each time it really does something.
  const step = useCallback((agentId: string) => { if (pulses.current.length < 40) pulses.current.push({ wire: agentId, t: 0 }); }, []);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0, last = performance.now();
    const tick = (now: number): void => {
      const ms = Math.min(50, now - last), g = layer.current;
      last = now;
      if (g && (pulses.current.length || g.childNodes.length)) {
        let out = '';
        pulses.current = pulses.current.filter((p) => {
          p.t += ms / 900;
          const path = g.ownerSVGElement?.querySelector<SVGPathElement>(`[data-wire="${p.wire}"]`);
          if (p.t >= 1 || !path) return false;
          const at = path.getPointAtLength(path.getTotalLength() * p.t);
          out += `<circle class="pulse" cx="${at.x}" cy="${at.y}" r="3" style="--c:${path.dataset.hue}"/>`;
          return true;
        });
        g.innerHTML = out;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <main id="main" tabIndex={-1} className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-6 py-3.5 max-sm:px-4">
        <h1 className="text-[18px] leading-6 font-strong">Live map</h1><span className="text-small text-ink-3">Who is working on what, right now</span><span className="flex-1" />
        <span className="flex items-center gap-4 text-small text-ink-3 max-sm:hidden">
          <span className="flex items-center gap-2"><i className="h-0.5 w-5.5 rounded-full bg-ink-2 shadow-[0_0_8px_var(--ink-2)]" />working</span>
          <span className="flex items-center gap-2"><i className="h-0.5 w-5.5 bg-[repeating-linear-gradient(90deg,var(--you)_0_5px,transparent_5px_9px)]" />waiting for you</span>
          <span className="flex items-center gap-2"><i className="size-1.5 rounded-full bg-ink shadow-[0_0_8px_var(--ink)]" />one thing an agent did</span>
        </span>
      </header>
      {!agents.length ? <div className="px-6"><EmptyLine action={<Link href={to.crew()} className="text-link underline underline-offset-2">Set up the crew</Link>}>There are no agents yet.</EmptyLine></div> : (
        <div ref={box} className="dots relative grid min-h-0 flex-1 grid-cols-[minmax(0,22rem)_minmax(3rem,1fr)_minmax(0,30rem)] content-start overflow-auto px-6 pb-6 max-lg:grid-cols-[minmax(0,18rem)_3rem_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:px-4">
          <svg aria-hidden className="wires pointer-events-none absolute top-0 left-0 w-full max-sm:hidden" style={{ height: drawn.height }}>
            {drawn.lines.map((l) => <g key={l.key} className={l.held ? 'held' : undefined} style={tint(l.hue)}><path className="glow" d={l.d} /><path d={l.d} {...(l.held ? {} : { 'data-wire': l.from, 'data-hue': l.hue })} /><circle cx={l.x1} cy={l.y1} r={3.5} /><circle cx={l.x2} cy={l.y2} r={3.5} /></g>)}
            <g ref={layer} />
          </svg>
          <section aria-label="Crew" className="relative z-10 flex flex-col gap-2">
            <h2 className="flex items-baseline justify-between pt-3.5 pb-0.5 text-ui font-strong">Crew<span className="text-small font-normal text-ink-3">{working ? `${working} working` : 'Nobody is working'}</span></h2>
            {agents.map((a) => <AgentBox key={a.id} agent={a} onStep={step} />)}
          </section>
          <section aria-label="Projects" className="relative z-10 col-start-3 flex flex-col gap-2 max-sm:col-start-1 max-sm:mt-4">
            <h2 className="flex items-baseline justify-between pt-3.5 pb-0.5 text-ui font-strong">Projects<span className="text-small font-normal text-ink-3">{count(list.length, 'project')}</span></h2>
            {list.map((p) => <ProjectBox key={p.id} projectId={p.id} />)}
            {!list.length && <p className="text-small text-ink-3">No project yet</p>}
          </section>
        </div>
      )}
    </main>
  );
}

/** One agent. While it works this is its terminal; otherwise one quiet line. */
const AgentBox = memo(function AgentBox({ agent, onStep }: { agent: Agent; onStep: (agentId: string) => void }) {
  const hue = useHue(agent.id), role = useRoleLine(agent.id), now = useApp((s) => busy(s.data).get(agent.id)), run = now?.run ?? null, told = useCallback(() => onStep(agent.id), [onStep, agent.id]);
  const words = agent.paused ? 'paused' : now?.asking ? 'asking you' : run ? runWord(run) : 'free';
  const head = <><Avatar name={agent.name} hue={hue} /><strong className="font-strong">{agent.name}</strong><span className="min-w-0 flex-1 truncate text-small text-ink-3">{role ?? ROLE[agent.role]}</span><span className={cx('text-small', now?.asking ? 'text-you-text' : run ? 'text-ink' : 'text-ink-3')}>{words}</span></>;
  if (!run) return <Link href={to.crew(agent.id)} data-agent={agent.id} className="flex h-9 shrink-0 items-center gap-2 rounded-card border border-dashed border-line-strong px-2 opacity-70 hover:opacity-100">{head}</Link>;
  return (
    <div data-agent={agent.id} style={tint(hue)} className="shrink-0 overflow-hidden rounded-card border border-[color-mix(in_srgb,var(--c)_34%,var(--line))] bg-term shadow-[0_0_30px_-12px_color-mix(in_srgb,var(--c)_55%,transparent)]">
      <Link href={to.job(run.jobId, 'work', { task: run.taskId })} className="flex h-8 items-center gap-2 bg-sheet px-2 focus-visible:-outline-offset-2">{head}</Link>
      <Term runId={run.id} rows={3} hue={hue} className="px-2.5" onStep={told} />
    </div>
  );
});

const ProjectBox = memo(function ProjectBox({ projectId }: { projectId: string }) {
  const project = useApp((s) => s.data.project[projectId]), jobs = useApp((s) => openJobs(s.data)[projectId]) ?? NONE;
  if (!project) return null;
  return (
    <div className="overflow-hidden rounded-card border bg-sheet">
      <Link href={to.chat(projectId)} className="flex items-center gap-2 px-3 py-2.5 font-strong hover:bg-hover focus-visible:-outline-offset-2"><span className="min-w-0 flex-1 truncate">{project.name}</span><code className="font-normal text-ink-3">{project.defaultBranch}</code></Link>
      {jobs.map((j) => <JobRows key={j.id} job={j} />)}
      {!jobs.length && <p className="border-t px-3 py-2 text-small text-ink-3">Nothing is open</p>}
    </div>
  );
});
const NONE: Job[] = [];
const openJobs = remember((s) => [s.job] as const, (jobs): Record<string, Job[]> => {
  const out: Record<string, Job[]> = {};
  for (const j of Object.values(jobs)) if (j.state !== 'done' && j.state !== 'dropped') (out[j.projectId] ??= []).push(j);
  for (const k in out) out[k]!.sort((a, b) => a.num - b.num);
  return out;
});
function JobRows({ job }: { job: Job }) {
  const tasks = useApp((s) => tasksOf(s.data, job.id)), key = useApp((s) => jobKey(s.data, job)), line = useApp((s) => jobLine(s.data, job, Date.now(), s.me?.id).text), live = tasks.filter((t) => t.phase !== 'done' && t.phase !== 'dropped');
  if (!tasks.length) return <Link href={to.job(job.id)} data-row={`job:${job.id}`} className={ROW}><code className="shrink-0 text-ink-3">{key}</code><span className="min-w-0 flex-1 leading-snug">{job.title}</span><span className="shrink-0 text-small text-ink-2">{job.state === 'plan_ready' ? 'plan is ready' : job.state === 'planning' ? 'planning' : line}</span></Link>;
  return <>{live.map((t) => <TaskLine key={t.id} task={t} code={key} />)}</>;
}
const ROW = 'flex min-h-9.5 items-center gap-2.5 border-t px-3 py-1.5 hover:bg-hover focus-visible:-outline-offset-2';
function TaskLine({ task, code }: { task: Task; code: string }) {
  const hue = useHue(task.builderId), held = stepOf(task).held;
  return (
    <Link href={to.job(task.jobId, null, { task: task.id })} data-row={task.id} className={cx(ROW, held && 'shadow-[inset_2px_0_var(--you)]')}>
      <code className="shrink-0 text-ink-3">{code}</code><span className="min-w-0 flex-1 leading-snug">{task.title}</span>
      <span className="max-lg:hidden"><PhaseBar task={task} hue={hue} /></span><span className={cx('shrink-0 text-small whitespace-nowrap', held ? 'text-you-text' : 'text-ink-2')}>{stepWord(task)}</span>
    </Link>
  );
}
