import { useState } from 'react';
import { useLocation } from 'wouter';
import { WIDE, useMedia } from '../../lib/media.ts';
import { to } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { projects } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { Strand } from '../../ui/Strand.tsx';
import { AskBox } from '../ask/AskBox.tsx';
import { DEMO, TRY } from './ideas.ts';
import { NoEngine } from './NoEngine.tsx';

/** Before the first job there is only one thing to do, so that is all there is. */
export function Welcome({ project }: { project: boolean }) {
  const [, go] = useLocation(), wide = useMedia(WIDE), [start, setStart] = useState(''), admin = useCan('admin'), can = useCan('member');
  const name = useApp((s) => projects(s.data)[0]?.name), ideas = useApp((s) => s.demo) ? DEMO : TRY;
  return (
    <div className="mx-auto max-w-2xl px-5 pt-[14vh] pb-16 max-sm:px-4 max-sm:pt-8">
      {!project ? <>
        <h1 className="text-title font-strong">Say what you want done. Your crew does it.</h1>
        <p className="mt-2 max-w-[60ch] text-read text-ink-2">Agents plan the change and build it in their own copy of your code. Your tests and a second agent check it. Then you see what shows that it works, and you decide.</p>
        <Way />
        {admin ? <><Button look="main" onClick={() => go(to.start())}>Set it up</Button><p className="mt-3 text-small text-ink-3">You need a Git repository and one coding agent, such as Claude Code or Codex. You are led through both.</p></>
          : <p className="border-l-2 border-line-strong pl-3">Nobody has added a project yet. Ask someone who runs this server to add one.</p>}
      </> : <>
        <h1 className="text-title font-strong">{can ? `What do you want done in ${name}?` : `Nothing has been asked for in ${name} yet`}</h1>
        {can && <>
          <p className="mt-2 mb-5 max-w-[60ch] text-read text-ink-2">{ideas === DEMO ? "The agents here follow scripts, so pick one of these. Start with the first: one test fails in this project, and until that is fixed the tests can't show much." : 'Say it the way you would to a colleague. One small thing is a good start.'}</p>
          <NoEngine className="mb-4" />
          <AskBox large start={start} onMade={wide ? (id) => go(to.job(id)) : undefined} />
          <ul aria-label="Ideas" className="mt-6">{ideas.map((t) => <li key={t}><button type="button" onClick={() => setStart(t)} className="w-full rounded-control border-t py-2.5 text-left text-ink-2 hover:text-ink pointer-coarse:min-h-11">{t}</button></li>)}</ul>
        </>}
      </>}
      {project && <figure className="mt-12 flex items-center gap-4 text-small text-ink-3">
        <Strand strokes={[{ at: 4, end: 'main' }, { at: 3, end: 'you' }, { at: 1.6, end: 'none' }]} />
        <figcaption className="max-w-[44ch]">Each job is drawn like this: one line for each task, on its way to the main branch. A yellow square waits for you.</figcaption>
      </figure>}
    </div>
  );
}
/** The way of a job, with its names. Later the same drawing is beside every job, without them. */
const Way = () => (
  <figure className="my-9">
    <div aria-hidden className="mb-1.5 grid grid-cols-4 text-small text-ink-3">{['Plan', 'Build', 'Check', 'Merge'].map((w) => <span key={w}>{w}</span>)}</div>
    <Strand strokes={[{ at: 4, end: 'main' }, { at: 3, end: 'you' }, { at: 1.6, end: 'none' }]} width="fill" />
    <figcaption className="mt-2.5 text-small text-ink-3">Each line is a task on its way to your main branch, on the right. A yellow square waits for you.</figcaption>
  </figure>
);
