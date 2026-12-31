import type { UsageLine, UsageReport } from '@crewline/protocol';
import type { Handlers } from '../ports.ts';
import { engineRow } from './shared.ts';

const DAY = 86_400_000;
const SUMS = 'sum(input) as input, sum(output) as output, sum(cacheRead) as cacheRead, sum(cacheWrite) as cacheWrite, sum(runs) as runs, sum(costUsd) as costUsd';
type Sums = Omit<UsageLine, 'key' | 'label'>;

export const usage: Handlers = {
  'usage.report'({ store }, { days, projectId }) {
    const now = store.now(), dates = Array.from({ length: days }, (_, i) => new Date(now.getTime() - (days - 1 - i) * DAY).toISOString().slice(0, 10));
    const from = dates[0]!, since = `${from}T00:00:00.000Z`;
    const where = `day >= ? ${projectId ? 'and projectId = ?' : ''}`, args = projectId ? [from, projectId] : [from];

    const byDay = new Map(store.all<Sums & { day: string }>(`select day, ${SUMS} from usage_day where ${where} group by day`, ...args).map((d) => [d.day, d]));
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, runs: 0, costUsd: null };
    const by = (column: 'engine' | 'agentId' | 'projectId', label: (key: string) => string): UsageLine[] =>
      store.all<Sums & { key: string }>(`select ${column} as key, ${SUMS} from usage_day where ${where} group by ${column} order by sum(input + cacheWrite + output) desc`, ...args).map((r) => ({ ...r, label: label(r.key) }));

    // Reviews and merges are counted from the records themselves, so the report can't disagree with a job.
    const inProject = projectId ? `and taskId in (select id from task where projectId = ?)` : '', more = projectId ? [projectId] : [];
    const names = new Map(store.list('agent').map((a) => [a.id, a.name]));
    const pairs = new Map<string, UsageReport['pairs'][number]>();
    let sentBack = 0;
    for (const r of store.list('review', `json_extract(doc, '$.status') = 'done' and json_extract(doc, '$.createdAt') >= ? ${inProject}`, since, ...more)) {
      const attempt = store.get('attempt', store.get('candidate', r.candidateId)?.attemptId ?? '');
      const builder = names.get(attempt?.builderId ?? '') ?? 'Unknown', key = `${builder}\n${r.reviewerName}`;
      const pair = pairs.get(key) ?? { builder, reviewer: r.reviewerName, reviews: 0, findings: 0, confirmed: 0, waived: 0 };
      pair.reviews++; pair.findings += r.findings.length;
      pair.confirmed += r.findings.filter((f) => f.confirmed).length; pair.waived += r.findings.filter((f) => f.waivedBy).length;
      pairs.set(key, pair);
      if (r.verdict === 'blocking') sentBack++;
    }
    const landed = store.one<{ n: number }>(`select count(*) as n from landing where status = 'landed' and json_extract(doc, '$.landedAt') >= ? ${projectId ? 'and projectId = ?' : ''}`, since, ...more)!.n;
    const unreportedRuns = store.one<{ n: number }>(`select count(*) as n from run where status = 'ended' and json_extract(doc, '$.endedAt') >= ? and json_extract(doc, '$.usage.input') + json_extract(doc, '$.usage.output') = 0 ${projectId ? `and json_extract(doc, '$.projectId') = ?` : ''}`, since, ...more)!.n;
    const cost = store.one<{ c: number | null }>(`select sum(costUsd) as c from usage_day where ${where}`, ...args)!.c;

    return {
      days: dates.map((day) => ({ ...none, ...byDay.get(day), day })),
      byEngine: by('engine', (k) => engineRow(store, k)?.label ?? k), byAgent: by('agentId', (k) => names.get(k) ?? 'Former agent'), byProject: by('projectId', (k) => store.get('project', k)?.name ?? 'Former project'),
      pairs: [...pairs.values()].sort((a, b) => b.reviews - a.reviews), landed, sentBack, costPerLandedUsd: cost !== null && landed ? cost / landed : null, unreportedRuns,
    };
  },
};
