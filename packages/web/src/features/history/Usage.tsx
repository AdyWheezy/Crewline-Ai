import type { UsageLine, UsageReport } from '@crewline/protocol';
import { useState } from 'react';
import { cx } from '../../lib/cx.ts';
import { money, short } from '../../lib/format.ts';
import { count } from '../../lib/time.ts';
import { useApp, useAsk } from '../../state/hooks.ts';
import { Button } from '../../ui/Button.tsx';
import { Section } from '../../ui/Page.tsx';
import { EmptyLine, Problem, Skeleton } from '../../ui/Quiet.tsx';
import { Select } from '../../ui/Select.tsx';
import { DayChart, Legend } from './DayChart.tsx';
import { bars, dayName, fresh, totals, type Measure } from './usage.ts';

const NAME: Record<Measure, string> = { tokens: 'Tokens', runs: 'Runs', cost: 'Cost' };
const HEAD = 'py-1.5 pr-4 text-left font-normal text-ink-3 last:pr-0', NUM = 'py-1.5 pr-4 text-right last:pr-0';
/** Work always takes tokens, so none at all means the engine didn't say. */
const told = (l: UsageLine): boolean => fresh(l) + l.cacheRead > 0;
const cost = (n: number | null): string => (n === null ? 'Not reported' : money(n));

/** What the crew used, by day, by engine, by agent and by project. A cost is only shown when an engine said it. */
export function Usage({ projectId }: { projectId: string | null }) {
  const [days, setDays] = useState('30'), [measure, setMeasure] = useState<Measure>('tokens'), [table, setTable] = useState(false);
  const asked = useAsk('usage.report', { days: Number(days), ...(projectId ? { projectId } : {}) }, { keep: true }), r = asked.data;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 py-3">
        <Select small label="Time" value={days} onChange={setDays} choices={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }]} />
        <Select small label="Measure" value={measure} onChange={setMeasure} choices={(Object.keys(NAME) as Measure[]).map((value) => ({ value, label: NAME[value] }))} />
        <Button size="sm" look="quiet" className="ml-auto" onClick={() => setTable(!table)}>{table ? 'Show the chart' : 'Show as a table'}</Button>
      </div>
      {asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem> : !r ? <Skeleton lines={6} /> : !r.days.some((d) => d.runs) ? <EmptyLine>No agent worked in this time.</EmptyLine> : <Report r={r} measure={measure} table={table} oneProject={!!projectId} />}
    </>
  );
}

function Report({ r, measure, table, oneProject }: { r: UsageReport; measure: Measure; table: boolean; oneProject: boolean }) {
  const all = totals(r.days), partly = r.byEngine.some((l) => l.costUsd === null), title = `${NAME[measure]} by day`;
  return (
    <>
      <p className="max-w-[66ch] text-ui">
        {r.landed ? `${count(r.landed, 'task')} merged` : 'Nothing merged'}, {r.sentBack ? `and reviewers sent work back ${r.sentBack === 1 ? 'once' : count(r.sentBack, 'time')}` : 'and nothing was sent back'}. {all.costUsd === null ? 'No engine reported what it cost.' : `Engines reported ${money(all.costUsd)}${r.costPerLandedUsd !== null ? `, or ${money(r.costPerLandedUsd)} for each merged task` : ''}${partly ? '. Some don’t say what they cost, so the real cost is higher' : ''}.`}
      </p>
      <Section title={title} className="mt-6" actions={measure === 'tokens' && !table && <Legend />}>
        {table ? <DaysTable r={r} /> : measure === 'cost' && all.costUsd === null ? <EmptyLine>No engine reported a cost in this time.</EmptyLine> : measure === 'tokens' && !fresh(all) && !all.cacheRead ? <EmptyLine>No engine reported any tokens in this time.</EmptyLine> : <DayChart bars={bars(r.days, measure)} measure={measure} label={title} />}
        {r.unreportedRuns > 0 && <p className="mt-2 text-small text-ink-3">{count(r.unreportedRuns, 'run')} didn't report any tokens, so {r.unreportedRuns === 1 ? 'it is' : 'they are'} only counted as {r.unreportedRuns === 1 ? 'a run' : 'runs'}.</p>}
      </Section>
      <Split title="By engine" lines={r.byEngine} measure={measure} />
      <Split title="By agent" lines={r.byAgent} measure={measure} />
      {!oneProject && r.byProject.length > 1 && <Split title="By project" lines={r.byProject} measure={measure} />}
      {r.pairs.length > 0 && <Pairs pairs={r.pairs} />}
    </>
  );
}

/** The bar follows what is being measured. The numbers are always all there. */
function Split({ title, lines, measure }: { title: string; lines: UsageLine[]; measure: Measure }) {
  const of = (l: UsageLine): number => (measure === 'tokens' ? fresh(l) : measure === 'runs' ? l.runs : l.costUsd ?? 0), most = Math.max(...lines.map(of), 0);
  const col = (m: Measure): string => cx(NUM, m !== measure && 'max-sm:hidden');
  return (
    <Section title={title}>
      <table className="w-full table-fixed text-ui">
        <thead className="text-small"><tr><th scope="col" className={cx(HEAD, 'w-28 sm:w-40')}>Name</th><th aria-hidden className="w-auto" /><th scope="col" className={cx(HEAD, col('tokens'), 'w-28 text-right')}>New tokens</th><th scope="col" className={cx(HEAD, 'w-28 text-right max-lg:hidden')}>Read again</th><th scope="col" className={cx(HEAD, col('runs'), 'w-20 text-right')}>Runs</th><th scope="col" className={cx(HEAD, col('cost'), 'w-28 text-right')}>Cost</th></tr></thead>
        <tbody>{lines.toSorted((a, b) => of(b) - of(a)).map((l) => (
          <tr key={l.key} className="border-t">
            <th scope="row" className="truncate py-1.5 pr-4 text-left font-mid">{l.label}</th>
            <td aria-hidden className="pr-4"><span className="block h-2 rounded-r-[4px] bg-ink" style={{ width: most && of(l) ? `max(2px, ${(of(l) / most) * 100}%)` : 0 }} /></td>
            <td className={cx(col('tokens'), !told(l) && 'text-ink-3')}>{told(l) ? short(fresh(l)) : 'Not reported'}</td><td className={cx(NUM, 'text-ink-3 max-lg:hidden')}>{told(l) ? short(l.cacheRead) : '–'}</td><td className={col('runs')}>{l.runs}</td><td className={cx(col('cost'), l.costUsd === null && 'text-ink-3')}>{cost(l.costUsd)}</td>
          </tr>
        ))}</tbody>
      </table>
    </Section>
  );
}

function DaysTable({ r }: { r: UsageReport }) {
  return (
    <div className="max-h-96 overflow-auto" tabIndex={0} role="region" aria-label="Usage by day">
      <table className="w-full text-ui"><thead className="sticky top-0 bg-field text-small"><tr>{['Day', 'New tokens', 'Read again', 'Runs', 'Cost'].map((h, i) => <th key={h} scope="col" className={cx(HEAD, i > 0 && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{r.days.toReversed().map((d) => <tr key={d.day} className="border-t"><th scope="row" className="py-1.5 text-left font-normal">{dayName(d.day)}</th><td className={NUM}>{short(fresh(d))}</td><td className={NUM}>{short(d.cacheRead)}</td><td className={NUM}>{d.runs}</td><td className={cx(NUM, d.costUsd === null && 'text-ink-3')}>{d.runs ? cost(d.costUsd) : '–'}</td></tr>)}</tbody></table>
    </div>
  );
}

function Pairs({ pairs }: { pairs: UsageReport['pairs'] }) {
  const data = useApp((s) => s.data.agent), engine = (name: string): string | undefined => Object.values(data).find((a) => a.name === name)?.engine;
  return (
    <Section title="Builders and their reviewers" about="A reviewer who never finds anything may be too easy on that builder. Try one on another engine.">
      <table className="w-full text-ui">
        <thead className="text-small"><tr>{['Pair', 'Reviews', 'Findings', 'Real', 'Set aside'].map((h, i) => <th key={h} scope="col" className={cx(HEAD, i > 0 && 'text-right', i > 2 && 'max-sm:hidden')}>{h}</th>)}</tr></thead>
        <tbody>{pairs.map((p) => (
          <tr key={`${p.builder} ${p.reviewer}`} className="border-t">
            <th scope="row" className="py-1.5 pr-4 text-left font-mid">{p.builder} and {p.reviewer}{engine(p.builder) && engine(p.builder) === engine(p.reviewer) && <span className="block text-small font-normal text-ink-3">On the same engine</span>}</th>
            <td className={NUM}>{p.reviews}</td><td className={NUM}>{p.findings}</td><td className={cx(NUM, 'max-sm:hidden')}>{p.confirmed}</td><td className={cx(NUM, 'max-sm:hidden')}>{p.waived}</td>
          </tr>
        ))}</tbody>
      </table>
    </Section>
  );
}
