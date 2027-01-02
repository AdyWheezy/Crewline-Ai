import type { Agent } from '@crewline/protocol';
import { IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { firstLine } from '../../lib/format.ts';
import { until } from '../../lib/time.ts';
import { to, type CrewPageProps } from '../../routes.ts';
import { useApp, useAsk, useTold } from '../../state/hooks.ts';
import { activeRuns, crew, engineOf } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { Menu, MenuItem } from '../../ui/Menu.tsx';
import { Page, Section } from '../../ui/Page.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { StateMark, type Mark } from '../../ui/StateMark.tsx';
import { AgentSheet } from './AgentSheet.tsx';
import { CustomSheet } from './CustomSheet.tsx';
import { engineWords, isCustom, isReady, modelName, sortEngines, stoppedBy } from './engines.ts';
import { EngineRow } from './EngineRow.tsx';
import { useLook } from './look.ts';
import { ModelServerSheet } from './ModelServerSheet.tsx';
import { roleBeside } from './roles.ts';
import { weekWords } from './week.ts';

const ORDER = ['builder', 'reviewer', 'planner'];
const GRID = 'sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.6fr)_minmax(0,1.1fr)] sm:items-baseline sm:gap-x-6';

/** Who works here, and the engines they run on. The address says which sheet is open, so Back closes it. */
export default function CrewPage({ id }: CrewPageProps) {
  const [, go] = useLocation(), data = useApp((s) => s.data), demo = useApp((s) => s.demo), admin = useCan('admin'), owner = useCan('owner') && !demo;
  const [start, setStart] = useState<{ engine?: string; model?: string }>();
  useLook(true);
  const agents = crew(data).toSorted((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role)), { found, missing } = sortEngines(Object.values(data.engine), demo);
  const close = (): void => { setStart(undefined); go(to.crew()); }, add = (engine: string, model?: string): void => { setStart({ engine, model }); go(to.crew('new'), { replace: true }); };
  const agent = id ? data.agent[id] : undefined, engine = id?.startsWith('acp:') ? engineOf(data, id) : undefined;
  return (
    <Page title="Crew" actions={admin && <Button icon={<IconPlus size={16} />} onClick={() => go(to.crew('new'))}>Add an agent</Button>}>
      {agents.length ? <>
        <div aria-hidden className={`hidden pb-2 text-small text-ink-3 ${GRID}`}><span>Agent</span><span>Engine and model</span><span>Doing now</span><span>Last seven days</span></div>
        <ul aria-label="Agents" className="-mx-3 border-b max-sm:-mx-4">{agents.map((a) => <AgentRow key={a.id} agent={a} open={a.id === id} />)}</ul>
      </> : <EmptyLine>{found.some(isReady) ? 'Nobody is on the crew yet. A builder is the one to add first.' : 'Nobody is on the crew yet. Get an engine ready below, and your first crew is made for you.'}</EmptyLine>}

      <Section title="Engines" className="mt-10" about="The programs that run your agents. They work with your own plan or key, on the computer where Crewline runs."
        actions={owner && <Menu align="end" trigger={<Button size="sm" icon={<IconPlus size={14} />}>Add an engine</Button>}>
          <MenuItem onClick={() => go(to.crew('model-server'))} hint="Ollama, LM Studio, or an address like the OpenAI API">A model server</MenuItem>
          <MenuItem onClick={() => go(to.crew('program'))} hint="Any agent that speaks the Agent Client Protocol">Another program</MenuItem>
        </Menu>}>
        {found.length > 0 && <ul aria-label="Engines on this server" className="mt-2 border-b">{found.map((e) => <EngineRow key={e.id} engine={e} onEdit={isCustom(e) ? () => go(to.crew(e.engine)) : e.config.baseUrl ? () => go(to.crew('model-server')) : undefined} />)}</ul>}
        {!found.length && !missing.length && <EmptyLine>Looking for engines on this server.</EmptyLine>}
        {missing.length > 0 && (
          <details open={!found.length} className="group mt-3">
            <summary className="w-fit rounded-control text-ink-2 hover:text-ink pointer-coarse:py-3">Others Crewline can use <span className="num text-ink-3">{missing.length}</span></summary>
            <ul aria-label="Engines that weren't found" className="mt-2 border-b">{missing.map((e) => <EngineRow key={e.id} engine={e} />)}</ul>
          </details>
        )}
      </Section>

      {(id === 'new' || agent) && <AgentSheet key={agent?.id ?? 'new'} agent={agent ?? null} start={start} onClose={close} />}
      {id === 'model-server' && owner && <ModelServerSheet onClose={close} onAgent={add} />}
      {(id === 'program' || engine) && owner && <CustomSheet key={id} engine={engine ?? null} onClose={close} onAgent={add} />}
    </Page>
  );
}

function AgentRow({ agent: a, open }: { agent: Agent; open: boolean }) {
  const data = useApp((s) => s.data), engine = engineOf(data, a.engine), report = useAsk('usage.report', { days: 7 }).data;
  const week = useTold((s, now) => weekWords(s.data, a, report, now));
  const role = roleBeside(a), model = [modelName(engine, a.model), a.effort && `${a.effort} effort`].filter(Boolean).join(', ');
  return (
    <li className={`relative border-t px-3 py-3 max-sm:px-4 sm:py-2.5 has-[[data-row]:focus-visible]:outline-2 has-[[data-row]:focus-visible]:-outline-offset-2 has-[[data-row]:focus-visible]:outline-link ${open ? 'bg-sheet' : 'hover:bg-hover'} ${GRID}`}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2"><Link href={to.crew(a.id)} data-row="" className="font-mid outline-none after:absolute after:inset-0 after:content-['']">{a.name}</Link>{role && <p className="text-small text-ink-3">{role}</p>}</div>
      <p className="min-w-0 max-sm:mt-1 max-sm:text-small max-sm:text-ink-2">{engine?.label ?? a.engine}<span className="text-ink-3">, {model.replace(/^Usual/, 'usual')}</span></p>
      <div className="min-w-0 max-sm:mt-1"><Doing agent={a} /></div>
      <p className="text-small text-ink-3 max-sm:mt-1">{week && <span className="sm:hidden">Last seven days: </span>}{week}</p>
    </li>
  );
}

/** What it does at this moment, or why it can't do anything. */
function Doing({ agent: a }: { agent: Agent }) {
  const data = useApp((s) => s.data), engine = engineOf(data, a.engine), runs = activeRuns(data).filter((r) => r.agentId === a.id), run = runs[0];
  const limit = useTold((_, now) => { const l = engine && stoppedBy(engine, now); return l ? `${engine.label} has reached its limit${l.resetsAt ? `. It carries on ${until(l.resetsAt, now)}` : ''}` : null; });
  const say = (mark: Mark, text: string) => <p className="flex items-start gap-2 text-ink-2"><StateMark mark={mark} className="mt-1" /><span className="min-w-0">{text}</span></p>;
  if (run) {
    const task = run.taskId ? data.task[run.taskId] : undefined, job = data.job[run.jobId], title = firstLine(task?.title ?? job?.title ?? 'a job', 70);
    const verb = { build: 'Building', review: 'Reviewing', plan: 'Planning', chat: 'Answering in' }[run.kind];
    return <p className="flex items-start gap-2"><StateMark mark="working" className="mt-1" /><span className="min-w-0">{verb} <Link href={to.job(run.jobId, 'work', { task: run.taskId, run: run.id })} className="relative z-10 underline decoration-line-strong underline-offset-2 hover:decoration-ink pointer-coarse:py-1">{title}</Link>{runs.length > 1 && <span className="text-ink-3"> and {runs.length - 1} more</span>}</span></p>;
  }
  if (a.paused) return say('stopped', 'Paused');
  if (!engine) return say('fail', 'Its engine is gone. Choose another');
  if (!isReady(engine)) return say(engine.probe ? 'fail' : 'waiting', !engine.enabled ? `${engine.label} is turned off` : `Can't start. ${engine.label}: ${engineWords(engine).word.toLowerCase()}`);
  return limit ? say('waiting', limit) : say('waiting', 'Free');
}
