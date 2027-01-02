import type { Job } from '@crewline/protocol';
import { IconSearch, IconX } from '@tabler/icons-react';
import { memo, useMemo, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useNow } from '../../lib/clock.ts';
import { cx } from '../../lib/cx.ts';
import { useDebounced } from '../../lib/debounce.ts';
import { short, tokens } from '../../lib/format.ts';
import { PHONE, useMedia } from '../../lib/media.ts';
import { to } from '../../routes.ts';
import { useApp, useAsk, usePrefs, useTold } from '../../state/hooks.ts';
import { openIn, projects, tasksOf } from '../../state/select.ts';
import { decisionLine, faceWord, jobFace, jobKey, jobLine, spent, strokesOf, type JobFace } from '../../state/say.ts';
import { useCan, useKeys } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { Page } from '../../ui/Page.tsx';
import { EmptyLine, Problem } from '../../ui/Quiet.tsx';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { Select } from '../../ui/Select.tsx';
import { StateMark, type Mark } from '../../ui/StateMark.tsx';
import { Strand } from '../../ui/Strand.tsx';
import { TAB, TAB_OFF, TAB_ON } from '../../ui/Tabs.tsx';
import { FIELD } from '../../ui/TextField.tsx';
import { focusAsk } from '../ask/focus.ts';
import { JobRow } from '../now/JobRow.tsx';
import { asFilter, countJobs, FILTERS, pickJobs } from './filter.ts';
import { useOlder } from './older.ts';

const PAGE = 60;
/** Every job there is. What is looked at lives in the address, so a view can be linked and Back works. */
export default function JobsPage() {
  const query = new URLSearchParams(useSearch()), [, go] = useLocation(), phone = useMedia(PHONE);
  const filter = asFilter(query.get('state')), who = query.get('who'), q = query.get('q') ?? '';
  const [text, setText] = useState(q), words = useDebounced(text, 80).trim();
  const projectId = usePrefs((p) => p.projectId), data = useApp((s) => s.data), team = useApp((s) => s.edition === 'team'), can = useCan('member');
  const jobs = useMemo(() => pickJobs(data, { filter, projectId, ownerId: who, q: words }), [data, filter, projectId, who, words]);
  const [limit, setLimit] = useState(PAGE), older = useOlder(projectId, filter);
  const found = useAsk('search', words.length > 2 ? { q: words, ...(projectId ? { projectId } : {}) } : null, { keep: true });
  const view = (next: { state?: string; who?: string | null }): string => to.jobs({ state: (next.state ?? filter) === 'all' ? null : next.state ?? filter, who: next.who === undefined ? who : next.who, q: text.trim() });
  useKeys({ f: () => document.querySelector<HTMLInputElement>('[data-find]')?.focus() });

  const shown = jobs.slice(0, limit), named = !projectId && projects(data).length > 1, listed = new Set(jobs.map((j) => j.id));
  // Nothing to sort through yet, so nothing to sort it with.
  const blank = filter === 'all' && !who && !text && !jobs.length && !older.more;
  const inside = words ? (found.data?.hits ?? []).filter((h) => h.jobId && !listed.has(h.jobId)).slice(0, 10) : [];
  return (
    <Page wide title="Jobs" actions={can && <Button onClick={() => { go(to.now()); setTimeout(focusAsk, 60); }}>Ask for something</Button>}>
      {!blank && <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b max-sm:-mx-4 max-sm:px-4">
        <nav aria-label="Show" className="flex min-w-0 gap-5 overflow-x-auto max-sm:gap-4 [scrollbar-width:none]">
          {FILTERS.map((f) => {
            const n = f.value === 'needs_you' || f.value === 'open' ? countJobs(data, f.value, projectId) : 0;
            return <Link key={f.value} href={view({ state: f.value })} onClick={() => setLimit(PAGE)} aria-current={f.value === filter ? 'true' : undefined} className={cx(TAB, f.value === filter ? TAB_ON : TAB_OFF, 'focus-visible:-outline-offset-2')}>{f.value === 'needs_you' ? faceWord(f.value, can) : f.label}{n > 0 && <span className="num font-normal text-ink-3">{n}</span>}</Link>;
          })}
        </nav>
        <span className="flex-1 max-lg:hidden" />
        <div className="flex items-center gap-2 pb-1.5 max-lg:w-full">
          {team && <Select small label="Asked by" value={who ?? ''} onChange={(id) => go(view({ who: id || null }))} choices={[{ value: '', label: 'Asked by anyone' }, ...Object.values(data.member).map((m) => ({ value: m.id, label: m.name }))]} />}
          <div className="relative flex-1 lg:w-64">
            <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input data-find="" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text.trim() !== q) go(view({}), { replace: true }); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); if (text) setText(''); else e.currentTarget.blur(); } }}
              aria-label="Find a job" placeholder="Find a job" className={cx(FIELD, 'h-7 w-full pr-7 pl-8 text-small pointer-coarse:h-11')} />
            {text && <button type="button" aria-label="Clear" onClick={() => setText('')} className="absolute inset-y-0 right-0 flex w-7 items-center justify-center text-ink-3 hover:text-ink pointer-coarse:w-11"><IconX size={14} /></button>}
          </div>
        </div>
      </div>}
      {!jobs.length ? <EmptyLine>{words ? `No job matches “${words}”.` : filter === 'needs_you' && !can ? 'Nothing needs a decision.' : EMPTY[filter]}</EmptyLine>
        : phone ? <ul className="-mx-4 border-b">{shown.map((j) => <JobRow key={j.id} id={j.id} selected={null} named={named} />)}</ul>
          : <Table jobs={shown} named={named} team={team} />}
      <div className="flex flex-wrap items-center gap-3 py-3">
        {jobs.length > limit ? <Button onClick={() => setLimit(limit + PAGE)}>Show more</Button> : older.more && !words && <Button busy={older.busy} onClick={() => void older.load().then(() => setLimit((n) => n + PAGE))}>Show older jobs</Button>}
        {older.error && <Problem>{older.error}</Problem>}
      </div>
      {inside.length > 0 && (
        <section aria-label="Found inside jobs" className="mt-4">
          <h2 className="pb-1.5 font-strong">Found inside jobs</h2>
          <ul className="border-b">{inside.map((h) => (
            <li key={h.id} className="relative border-t py-2.5 hover:bg-hover"><Link href={to.job(h.jobId!, h.kind === 'message' ? 'talk' : null)} data-row="" className="font-mid after:absolute after:inset-0 after:content-['']">{h.title}</Link><p className="text-small text-ink-3">{h.snippet.replace(/<\/?(mark|b)>/g, '')}</p></li>
          ))}</ul>
        </section>
      )}
    </Page>
  );
}
const EMPTY: Record<string, string> = { all: 'Nothing has been asked for yet.', open: 'Nothing is under way.', needs_you: 'Nothing needs you.', done: 'Nothing has merged yet.', stopped: 'Nothing was stopped.' };

const MARK: Record<JobFace, Mark> = { needs_you: 'you', working: 'working', waiting: 'waiting', paused: 'stopped', done: 'pass', stopped: 'stopped' };
const TH = 'py-2 pr-4 text-left text-small font-normal whitespace-nowrap text-ink-3', TD = 'py-2.5 pr-4 align-middle';
function Table({ jobs, named, team }: { jobs: Job[]; named: boolean; team: boolean }) {
  return (
    <table className="w-full border-collapse">
      <thead><tr>
        <th scope="col" className={cx(TH, 'w-32')}><span className="sr-only">How far</span></th><th scope="col" className={cx(TH, 'w-24 max-lg:hidden')}>Number</th><th scope="col" className={TH}>Job</th><th scope="col" className={cx(TH, 'w-32')}>State</th>
        {named && <th scope="col" className={cx(TH, 'w-36 max-lg:hidden')}>Project</th>}{team && <th scope="col" className={cx(TH, 'w-28 max-lg:hidden')}>Asked by</th>}
        <th scope="col" className={cx(TH, 'w-20 text-right max-lg:pr-0')}>Asked</th><th scope="col" className={cx(TH, 'w-20 text-right max-lg:hidden')}>Took</th><th scope="col" className={cx(TH, 'w-20 pr-0 text-right max-lg:hidden')}>Tokens</th>
      </tr></thead>
      <tbody>{jobs.map((j) => <Line key={j.id} job={j} named={named} team={team} />)}</tbody>
    </table>
  );
}
const Line = memo(function Line({ job, named, team }: { job: Job; named: boolean; team: boolean }) {
  const tasks = useApp((s) => tasksOf(s.data, job.id)), face = useApp((s) => jobFace(s.data, job)), asking = useApp((s) => openIn(s.data, job.id).length > 0);
  const can = useCan('member'), number = useApp((s) => jobKey(s.data, job)), project = useApp((s) => s.data.project[job.projectId]?.name), owner = useApp((s) => s.data.member[job.ownerId]?.name.split(' ')[0]);
  const line = useTold(({ data }, now) => (face === 'needs_you' && openIn(data, job.id)[0] ? decisionLine(data, openIn(data, job.id)[0]!) : face === 'working' || face === 'waiting' ? jobLine(data, job, now).text : '')), took = useNow((now) => spent(job, now)), used = tokens(job.usage);
  return (
    <tr className="relative border-t hover:bg-hover has-[[data-row]:focus-visible]:outline-2 has-[[data-row]:focus-visible]:-outline-offset-2 has-[[data-row]:focus-visible]:outline-link">
      <td className={TD}><Strand strokes={strokesOf(job, tasks, asking)} width={112} /></td>
      <td className={cx(TD, 'num text-small text-ink-3 max-lg:hidden')}>{number}</td>
      <td className={TD}><Link href={to.job(job.id)} data-row="" className="font-mid outline-none after:absolute after:inset-0 after:content-['']">{job.title}</Link>{line && <span className="block text-small text-ink-3">{line}</span>}</td>
      <td className={cx(TD, 'whitespace-nowrap')}><span className={cx('inline-flex items-center gap-2', face === 'needs_you' ? 'font-mid' : 'text-ink-2')}><StateMark mark={MARK[face]} />{faceWord(face, can)}</span></td>
      {named && <td className={cx(TD, 'text-ink-2 max-lg:hidden')}>{project}</td>}{team && <td className={cx(TD, 'text-ink-2 max-lg:hidden')}>{owner}</td>}
      <td className={cx(TD, 'num text-right text-small text-ink-3 max-lg:pr-0')}><RelativeTime at={job.createdAt} /></td><td className={cx(TD, 'num text-right text-small whitespace-nowrap text-ink-3 max-lg:hidden')}>{face === 'done' ? took : ''}</td>
      <td className={cx(TD, 'pr-0 text-right text-small text-ink-3 max-lg:hidden')}>{used ? short(used) : ''}</td>
    </tr>
  );
});
