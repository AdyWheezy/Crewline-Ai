import { useState } from 'react';
import { useLocation } from 'wouter';
import { to } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { projects } from '../../state/select.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { Strand } from '../../ui/Strand.tsx';
import { AskBox } from '../ask/AskBox.tsx';
import { DEMO, TRY } from './ideas.ts';

/** Before the first job there is only one thing to do, so that is all there is. */
export function Welcome({ project }: { project: boolean }) {
  const [, go] = useLocation(), [start, setStart] = useState(''), admin = useCan('admin'), can = useCan('member');
  const name = useApp((s) => projects(s.data)[0]?.name), ideas = useApp((s) => s.demo) ? DEMO : TRY;
  return (
    <div className="mx-auto max-w-2xl px-5 pt-[14vh] pb-16 max-sm:px-4 max-sm:pt-8">
      {!project ? <>
        <h1 className="text-title font-strong">Start with a project</h1>
        <p className="mt-2 max-w-[60ch] text-read text-ink-2">{admin ? 'Pick a repository, and then ask for something small. You see the plan, the work and the proof before anything merges.' : 'Nobody has added a project yet. Ask someone who runs this server to add one.'}</p>
        {admin && <Button look="main" className="mt-6" onClick={() => go(to.start('project'))}>Add a project</Button>}
      </> : <>
        <h1 className="text-title font-strong">{can ? `What do you want done in ${name}?` : `Nothing has been asked for in ${name} yet`}</h1>
        {can && <>
          <p className="mt-2 mb-5 max-w-[60ch] text-read text-ink-2">{ideas === DEMO ? 'The agents here follow scripts, so pick one of these. The first shows the most.' : 'Say it the way you would to a colleague. One small thing is a good start.'}</p>
          <AskBox large start={start} />
          <ul aria-label="Ideas" className="mt-6">{ideas.map((t) => <li key={t}><button type="button" onClick={() => setStart(t)} className="w-full rounded-control border-t py-2.5 text-left text-ink-2 hover:text-ink pointer-coarse:min-h-11">{t}</button></li>)}</ul>
        </>}
      </>}
      <figure className="mt-12 flex items-center gap-4 text-small text-ink-3">
        <Strand strokes={[{ at: 4, end: 'main' }, { at: 3, end: 'you' }, { at: 1.6, end: 'none' }]} />
        <figcaption className="max-w-[44ch]">Each job is drawn like this: one line for each task, on its way to the main branch. A yellow square waits for you.</figcaption>
      </figure>
    </div>
  );
}
