import { NO_USAGE } from '@crewline/protocol';
import type { Ctx, LiveRun } from './context.ts';
import { settings, wasDone } from './rows.ts';
import type { Job, Run, TokenUsage, UsageTotal } from './types.ts';

type Count = Pick<UsageTotal, 'input' | 'cacheRead' | 'cacheWrite' | 'output' | 'costUsd' | 'costBasis'>;
/** What a budget in tokens counts. Reading from a cache is nearly free, so it's left out. */
export const tokensOf = (u: Count): number => u.input + u.cacheWrite + u.output;
export function addUsage(a: UsageTotal, b: Count): UsageTotal {
  return { input: a.input + b.input, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output,
    costUsd: b.costUsd === null ? a.costUsd : (a.costUsd ?? 0) + b.costUsd, costBasis: b.costUsd === null ? a.costBasis : a.costBasis === 'client-estimate' ? a.costBasis : b.costBasis };
}

/**
 * Engines count in different ways: per call, per turn, or a running total that may include what earlier runs of the
 * same session used. This turns every reading into what is new, so nothing is counted twice.
 */
export class Meter {
  total: UsageTotal = { ...NO_USAGE };
  /** Not yet written to the database, by model. */
  #fresh = new Map<string, UsageTotal>();
  #last = new Map<string, Count>();
  #before: UsageTotal | null;
  /** `before` is what earlier runs of this same session were counted for. */
  constructor(before: UsageTotal | null) { this.#before = before && tokensOf(before) + before.cacheRead > 0 ? { ...before } : null; }

  read(u: TokenUsage): void {
    const model = u.model ?? '';
    const now: Count = { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, output: u.output, costUsd: u.cost?.usd ?? null, costBasis: u.cost?.basis ?? null };
    let from: Count | null = null;
    if (u.scope === 'cumulative') {
      from = this.#last.get(model) ?? this.#carried(now);
      this.#last.set(model, now);
    }
    const less = (k: 'input' | 'cacheRead' | 'cacheWrite' | 'output'): number => Math.max(0, now[k] - (from?.[k] ?? 0));
    const add: Count = { input: less('input'), cacheRead: less('cacheRead'), cacheWrite: less('cacheWrite'), output: less('output'),
      costUsd: now.costUsd === null ? null : Math.max(0, now.costUsd - (from?.costUsd ?? 0)), costBasis: now.costBasis };
    this.total = addUsage(this.total, add);
    this.#fresh.set(model, addUsage(this.#fresh.get(model) ?? { ...NO_USAGE }, add));
  }
  /** A first total below what was already counted can't include it, so the session started again from zero. */
  #carried(now: Count): Count | null {
    const b = this.#before;
    if (!b) return null;
    if (tokensOf(now) + now.cacheRead < tokensOf(b) + b.cacheRead) { this.#before = null; return null; }
    this.#before = null;
    return b;
  }
  take(): [string, UsageTotal][] { const out = [...this.#fresh]; this.#fresh.clear(); return out; }
}

/** What earlier runs of the same engine session were counted for. */
export function countedBefore(ctx: Ctx, run: Run, nativeId: string | undefined): UsageTotal | null {
  if (!nativeId) return null;
  const same = ctx.store.list('run', `jobId = ? and status = 'ended' and json_extract(doc, '$.session.nativeId') = ?`, run.jobId, nativeId);
  return same.length ? same.reduce((sum, r) => addUsage(sum, r.usage), { ...NO_USAGE }) : null;
}

export function saveUsageDay(ctx: Ctx, run: Run, fresh: [string, UsageTotal][], first: boolean): void {
  const day = ctx.store.now().toISOString().slice(0, 10);
  const rows = fresh.length ? fresh : first ? [['', { ...NO_USAGE }] as [string, UsageTotal]] : [];
  rows.forEach(([model, u], i) => ctx.store.run(
    `insert into usage_day (day, projectId, jobId, agentId, engine, model, input, cacheRead, cacheWrite, output, costUsd, runs) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (day, jobId, agentId, engine, model) do update set input = input + excluded.input, cacheRead = cacheRead + excluded.cacheRead, cacheWrite = cacheWrite + excluded.cacheWrite,
     output = output + excluded.output, costUsd = case when excluded.costUsd is null then costUsd else coalesce(costUsd, 0) + excluded.costUsd end, runs = runs + excluded.runs`,
    day, run.projectId, run.jobId, run.agentId, run.engine, model || run.model || '', u.input, u.cacheRead, u.cacheWrite, u.output, u.costUsd, first && i === 0 ? 1 : 0));
}

export const spentToday = (ctx: Ctx): number => ctx.store.one<{ usd: number | null }>('select sum(costUsd) as usd from usage_day where day = ?', ctx.store.now().toISOString().slice(0, 10))?.usd ?? 0;

/** A guess at what one more run will use, from the last ones of the same kind. */
function usual(ctx: Ctx, projectId: string, kind: Run['kind']): { usd: number; tokens: number } {
  const past = ctx.store.list('run', `status = 'ended' and json_extract(doc, '$.projectId') = ? and json_extract(doc, '$.kind') = ? order by id desc limit 10`, projectId, kind).filter((r) => tokensOf(r.usage) > 0);
  const mean = (of: (r: Run) => number): number => past.reduce((sum, r) => sum + of(r), 0) / past.length;
  return past.length ? { usd: mean((r) => r.usage.costUsd ?? 0), tokens: mean((r) => tokensOf(r.usage)) } : { usd: 0.25, tokens: 50_000 };
}

/**
 * Whether a run may start. What running agents are expected to still use counts as spent, so several starting at
 * once can't go past the limit together. The last run always gets to use what is left.
 */
export function jobRoom(ctx: Ctx, job: Job, kind: Run['kind'] = 'build'): { ok: boolean; why: string } {
  const daily = wasDone(ctx, `daily:${job.id}:${ctx.store.now().toISOString().slice(0, 10)}`) ? null : settings(ctx).dailyBudgetUsd;
  const held = (runs: LiveRun[]) => runs.reduce((sum, l) => { const u = usual(ctx, l.run.projectId, l.run.kind); return { usd: sum.usd + Math.max(0, u.usd - (l.run.usage.costUsd ?? 0)), tokens: sum.tokens + Math.max(0, u.tokens - tokensOf(l.run.usage)) }; }, { usd: 0, tokens: 0 });
  const all = [...ctx.live.values()], mine = all.filter((l) => l.run.jobId === job.id), next = usual(ctx, job.projectId, kind);
  const fits = (used: number, holding: number, cap: number, want: number, busy: boolean): boolean => used < cap && (!busy || used + holding + want <= cap);
  if (job.budgetUsd !== null && !fits(job.usage.costUsd ?? 0, held(mine).usd, job.budgetUsd, next.usd, mine.length > 0)) return { ok: false, why: `The job may use $${job.budgetUsd.toFixed(2)}, and that is used up.` };
  if (job.budgetTokens !== null && !fits(tokensOf(job.usage), held(mine).tokens, job.budgetTokens, next.tokens, mine.length > 0)) return { ok: false, why: `The job may use ${job.budgetTokens.toLocaleString('en')} tokens, and they are used up.` };
  if (daily !== null && !fits(spentToday(ctx), held(all).usd, daily, next.usd, all.length > 0)) return { ok: false, why: `Today's limit of $${daily.toFixed(2)} for the whole crew is used up.` };
  return { ok: true, why: '' };
}
/** True when it is really used up, not only spoken for by agents that are still working. */
export function usedUp(ctx: Ctx, job: Job): string | null {
  const share = budgetShare(ctx, job);
  return share.used >= 1 ? share.why : null;
}
export function budgetShare(ctx: Ctx, job: Job): { used: number; why: string } {
  const daily = wasDone(ctx, `daily:${job.id}:${ctx.store.now().toISOString().slice(0, 10)}`) ? null : settings(ctx).dailyBudgetUsd;
  const parts = [
    job.budgetUsd === null ? null : { used: (job.usage.costUsd ?? 0) / job.budgetUsd, why: `The job may use $${job.budgetUsd.toFixed(2)}, and that is used up.` },
    job.budgetTokens === null ? null : { used: tokensOf(job.usage) / job.budgetTokens, why: `The job may use ${job.budgetTokens.toLocaleString('en')} tokens, and they are used up.` },
    daily === null ? null : { used: spentToday(ctx) / daily, why: `Today's limit of $${daily.toFixed(2)} for the whole crew is used up.` },
  ].filter((p) => p !== null);
  return parts.sort((a, b) => b.used - a.used)[0] ?? { used: 0, why: '' };
}
