import { NO_USAGE, RANK } from '@crewline/protocol';
import type { Actor } from '../store/store.ts';
import type { Ctx } from './context.ts';
import { settings } from './rows.ts';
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

interface Going { jobId: string; projectId: string; kind: Run['kind']; used: UsageTotal }
/** Every run that is going, and every one that has a yes but hasn't begun. `self` is the one that asks. */
function underWay(ctx: Ctx, self?: string): Going[] {
  const live = [...ctx.live.values()].map((l) => l.run), out: Going[] = live.map((r) => ({ jobId: r.jobId, projectId: r.projectId, kind: r.kind, used: r.usage }));
  for (const [key, { kind, subject }] of ctx.ops) {
    if (key === self || (kind !== 'build' && kind !== 'review' && kind !== 'plan' && kind !== 'chat') || live.some((r) => r.kind === kind && (r.taskId ?? r.jobId) === subject)) continue;
    const of = kind === 'build' || kind === 'review' ? ctx.store.get('task', subject) : ctx.store.get('job', subject);
    if (of) out.push({ jobId: 'jobId' in of ? of.jobId : of.id, projectId: of.projectId, kind, used: { ...NO_USAGE } });
  }
  return out;
}
const dailyKey = (ctx: Ctx, jobId: string): string => `daily:${jobId}:${ctx.store.now().toISOString().slice(0, 10)}`;
/** What the whole crew may have used today before this job has to stop. A person may have raised it for this job and this day. */
function dailyLimit(ctx: Ctx, jobId: string): number | null {
  const usual = settings(ctx).dailyBudgetUsd, raised = usual === null ? null : ctx.store.one<{ result: string | null }>('select result from effect where key = ?', dailyKey(ctx, jobId))?.result;
  return raised ? Math.max(usual!, JSON.parse(raised) as number) : usual;
}

/**
 * Whether a run may start. What running agents are expected to still use counts as spent, so several starting at
 * once can't go past the limit together. The last run always gets to use what is left.
 */
export function jobRoom(ctx: Ctx, job: Job, kind: Run['kind'] = 'build', self?: string): { ok: boolean; why: string } {
  const daily = dailyLimit(ctx, job.id);
  if (daily === null && job.budgetUsd === null && job.budgetTokens === null) return { ok: true, why: '' };
  const known = new Map<string, ReturnType<typeof usual>>(), guess = (projectId: string, k: Run['kind']) => { const key = `${projectId} ${k}`, had = known.get(key) ?? usual(ctx, projectId, k); known.set(key, had); return had; };
  const held = (runs: Going[]) => runs.reduce((sum, r) => { const u = guess(r.projectId, r.kind); return { usd: sum.usd + Math.max(0, u.usd - (r.used.costUsd ?? 0)), tokens: sum.tokens + Math.max(0, u.tokens - tokensOf(r.used)) }; }, { usd: 0, tokens: 0 });
  const all = underWay(ctx, self), mine = all.filter((r) => r.jobId === job.id), next = guess(job.projectId, kind);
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
/** For a question about a budget: whether the answer would raise the limit for the whole crew, which takes an admin. */
export const aboutDaily = (ctx: Ctx, jobId: string): { daily: true } | null => { const daily = dailyLimit(ctx, jobId); return daily !== null && spentToday(ctx) >= daily ? { daily: true } : null; };
/** Allows as much again, of whatever was used up and of nothing else. The day's limit may have run out after the question was asked, so that one is only raised by somebody who may. Anybody else's answer leads to a new question. */
export function allowMore(ctx: Ctx, jobId: string, actor: Actor): void {
  const job = ctx.store.must('job', jobId), usd = job.usage.costUsd ?? 0, tokens = tokensOf(job.usage), daily = dailyLimit(ctx, jobId);
  const patch = { ...(job.budgetUsd !== null && usd >= job.budgetUsd ? { budgetUsd: usd + job.budgetUsd } : {}), ...(job.budgetTokens !== null && tokens >= job.budgetTokens ? { budgetTokens: tokens + job.budgetTokens } : {}) };
  if (Object.keys(patch).length) ctx.store.commit({ type: 'job.budget', text: 'The budget was raised', actor, projectId: job.projectId, jobId }, (w) => w.set('job', job, patch));
  if (daily !== null && spentToday(ctx) >= daily && RANK[ctx.store.get('member', actor.id)?.role ?? 'viewer'] >= RANK.admin) { ctx.store.planEffect(dailyKey(ctx, jobId), 'daily', null); ctx.store.finishEffect(dailyKey(ctx, jobId), spentToday(ctx) + settings(ctx).dailyBudgetUsd!); }
}
export function budgetShare(ctx: Ctx, job: Job): { used: number; why: string } {
  const daily = dailyLimit(ctx, job.id);
  const parts = [
    job.budgetUsd === null ? null : { used: (job.usage.costUsd ?? 0) / job.budgetUsd, why: `The job may use $${job.budgetUsd.toFixed(2)}, and that is used up.` },
    job.budgetTokens === null ? null : { used: tokensOf(job.usage) / job.budgetTokens, why: `The job may use ${job.budgetTokens.toLocaleString('en')} tokens, and they are used up.` },
    daily === null ? null : { used: spentToday(ctx) / daily, why: `Today's limit of $${daily.toFixed(2)} for the whole crew is used up.` },
  ].filter((p) => p !== null);
  return parts.sort((a, b) => b.used - a.used)[0] ?? { used: 0, why: '' };
}
