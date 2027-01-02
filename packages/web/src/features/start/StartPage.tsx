import type { Project } from '@crewline/protocol';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { to, type StartPageProps } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { projects } from '../../state/select.ts';
import { useCan, useTitle } from '../../state/ui.ts';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { LINK } from '../settings/parts.tsx';
import { isReady } from '../crew/engines.ts';
import { ApproveChecks } from './ApproveChecks.tsx';
import { Engines } from './Engines.tsx';
import { FirstAsk } from './FirstAsk.tsx';
import { PickProject } from './PickProject.tsx';
import { StepLine } from './StepLine.tsx';
import { stepFor, type Draft } from './steps.ts';

/** From nothing to a first job, and later the way to add one more project. */
export default function StartPage({ step }: StartPageProps) {
  const data = useApp((s) => s.data), demo = useApp((s) => s.demo), can = useCan('admin'), [, go] = useLocation(), top = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null), [added, setAdded] = useState<Project | null>(null), chosen = usePrefs((p) => p.projectId);
  // Counting steps only helps the first time. Whoever adds a second project knows the way.
  const [first] = useState(() => !Object.keys(data.job).length), at = stepFor(step, data, draft, demo), all = projects(data), project = data.project[added?.id ?? chosen ?? ''] ?? all[0];
  useTitle(first ? 'Start' : 'Add a project');
  useEffect(() => { if (step !== at) go(to.start(at), { replace: true }); }, [step, at, go]);
  useEffect(() => { document.scrollingElement?.scrollTo(0, 0); if (at === 'checks') top.current?.focus(); }, [at]);
  if (!can) return <Frame><EmptyLine>Only an admin can set this up. Ask one of them to add your project.</EmptyLine></Frame>;
  if (demo && at !== 'ask') return <Frame><EmptyLine>The demo comes with its own project and agents. <Link href={to.now()} className={LINK}>Go and ask for something</Link></EmptyLine></Frame>;
  return (
    <Frame>
      <div ref={top} tabIndex={-1} className="outline-none">
        {first && <StepLine at={at} engine={Object.values(data.engine).some(isReady)} />}
        {at === 'engines' ? <Engines onNext={() => go(to.start(all.length ? 'ask' : 'project'))} />
          : at === 'project' ? <PickProject start={draft?.source ?? ''} onFound={(d) => { setDraft(d); go(to.start('checks')); }} />
            : at === 'checks' && draft ? <ApproveChecks draft={draft} onChange={setDraft} onBack={() => go(to.start('project'))} onAdded={(p) => { setAdded(p); setDraft(null); go(to.start('ask'), { replace: true }); }} />
              : project && <FirstAsk key={project.id} project={project} />}
      </div>
    </Frame>
  );
}
const Frame = ({ children }: { children: ReactNode }) => <div className="mx-auto max-w-3xl px-5 pt-10 pb-20 max-sm:px-4 max-sm:pt-5">{children}</div>;
