import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import { to } from '../../routes.ts';
import { useApp, usePrefs } from '../../state/hooks.ts';
import { projects } from '../../state/select.ts';
import { Button } from '../../ui/Button.tsx';
import { EmptyLine } from '../../ui/Quiet.tsx';
import { FIELD } from '../../ui/TextField.tsx';
import { JobRow } from '../now/JobRow.tsx';
import { pickJobs } from './filter.ts';

/** The jobs in one narrow column, for beside the one that is open. */
export default function JobsBeside({ selected }: { selected: string | null }) {
  const data = useApp((s) => s.data), projectId = usePrefs((p) => p.projectId), [q, setQ] = useState(''), [limit, setLimit] = useState(40);
  const jobs = useMemo(() => pickJobs(data, { filter: 'all', projectId, ownerId: null, q }), [data, projectId, q]), named = !projectId && projects(data).length > 1;
  return (
    <div className="pb-12">
      <div className="flex items-center gap-3 px-5 pt-2 pb-3">
        <Link href={to.jobs()} className="font-strong underline-offset-2 hover:underline">Jobs</Link>
        <input data-find="" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a job" placeholder="Find a job" className={cx(FIELD, 'h-9 min-w-0 flex-1')} />
      </div>
      {jobs.length ? <ul className="border-b">{jobs.slice(0, limit).map((j) => <JobRow key={j.id} id={j.id} selected={selected} named={named} />)}</ul> : <EmptyLine className="px-5">No job matches “{q}”.</EmptyLine>}
      {jobs.length > limit && <div className="px-5 py-3"><Button size="sm" onClick={() => setLimit(limit + 40)}>Show more</Button></div>}
    </div>
  );
}
