import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import { WIDE, useMedia } from '../../lib/media.ts';
import { count } from '../../lib/time.ts';
import { to } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { activeRuns, projects } from '../../state/select.ts';
import { useCan, useTitle } from '../../state/ui.ts';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { AskBox } from '../ask/AskBox.tsx';
import { DecisionRow } from './DecisionRow.tsx';
import { nothingLine } from './compare.ts';
import { JobRow } from './JobRow.tsx';
import { NoEngine } from './NoEngine.tsx';
import { Welcome } from './Welcome.tsx';
import { useHeldStill, useNowLists } from './lists.ts';
import { useSlide } from './useSlide.ts';

/** The home screen: what needs you, what is moving, what merged. In that order, whatever happens. */
export function NowList({ selected }: { selected: string | null }) {
  const any = useApp((s) => projects(s.data).length > 0), jobs = useApp((s) => Object.keys(s.data.job).length > 0);
  useTitle(selected ? '' : 'Now');
  return any && jobs ? <Lists selected={selected} /> : <Welcome project={any} />;
}

function Lists({ selected }: { selected: string | null }) {
  const list = useRef<HTMLDivElement>(null), can = useCan('member');
  const next = useNowLists(), { shown, waiting, catchUp } = useHeldStill(next, list), working = useApp((s) => activeRuns(s.data).length > 0), nothing = nothingLine(shown, next, can, working), [, go] = useLocation(), wide = useMedia(WIDE);
  const all = usePrefs((p) => !p.projectId), many = useApp((s) => projects(s.data).length > 1), named = all && many;
  const [aside, setAside] = useState(false);
  useSlide(list, shown);
  const needs = shown.mine.length + shown.anyone.length;
  return (
    <div className="pb-12">
      {selected ? <h2 className="sr-only">Now</h2> : <h1 className="sr-only">Now</h1>}
      {can && <div className="px-5 pt-2 max-sm:px-4"><AskBox onMade={wide ? (id) => go(to.job(id)) : undefined} /></div>}
      <NoEngine className="px-5 pt-4 max-sm:px-4" />
      <div ref={list}>
        {/* Its place is kept, so its coming and going moves nothing. */}
        <div className="sticky top-0 z-20 flex h-0 justify-center" role="status">
          {waiting > 0 && <button type="button" onClick={catchUp} className="mt-1 h-7 rounded-control bg-act px-3 text-small font-mid text-act-ink shadow-menu pointer-coarse:h-11">{count(waiting, 'update')}</button>}
        </div>
        <Group title={can ? 'Needs you' : 'Needs a decision'} n={needs} needs>
          {shown.mine.map((id) => <DecisionRow key={id} id={id} selected={selected} named={named} />)}
          {can && shown.anyone.length > 0 && <li className="border-t px-5 pt-3 pb-1.5 text-small text-ink-3 max-sm:px-4">For anyone</li>}
          {shown.anyone.map((id) => <DecisionRow key={id} id={id} selected={selected} named={named} />)}
          {nothing && <li className="border-t px-5 max-sm:px-4"><EmptyLine action={nothing.more && <button type="button" onClick={catchUp} className="text-link underline underline-offset-2">Show it</button>}>{nothing.text}</EmptyLine></li>}
          {shown.aside.length > 0 && (
            <li className="border-t px-5 max-sm:px-4">
              <button type="button" aria-expanded={aside} onClick={() => setAside(!aside)} className="py-2.5 text-small text-ink-3 underline-offset-2 hover:text-ink hover:underline pointer-coarse:min-h-11">{count(shown.aside.length, 'thing')} set aside</button>
            </li>
          )}
          {aside && shown.aside.map((id) => <DecisionRow key={id} id={id} selected={selected} named={named} aside />)}
        </Group>
        {shown.moving.length > 0 && <Group title="Moving" n={shown.moving.length}>{shown.moving.map((id) => <JobRow key={id} id={id} selected={selected} named={named} />)}</Group>}
        {shown.merged.length > 0 && <Group title="Merged since you were last here" n={shown.merged.length}>{shown.merged.map((id) => <JobRow key={id} id={id} selected={selected} named={named} />)}</Group>}
        {shown.lately.length > 0 && <Group title="Merged lately" more={<Link href={to.history()} className="relative font-normal text-small text-ink-3 underline-offset-2 after:absolute after:-inset-x-2 after:-inset-y-3.5 after:content-[''] hover:text-ink hover:underline">All of it</Link>}>{shown.lately.map((id) => <JobRow key={id} id={id} selected={selected} named={named} />)}</Group>}
      </div>
    </div>
  );
}

function Group({ title, n, needs, more, children }: { title: string; n?: number; needs?: boolean; more?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-6" {...(needs ? { 'data-needs': '' } : {})}>
      <h2 className="flex items-baseline gap-2 px-5 pb-1.5 font-strong max-sm:px-4"><span>{title}</span>{n ? <span className="num font-normal text-ink-3">{n}</span> : null}<span className="flex-1" />{more}</h2>
      <ul className="border-b">{children}</ul>
    </section>
  );
}
