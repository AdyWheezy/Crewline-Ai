import type { Criterion, Job, Plan, Risk, Task } from '@crewline/protocol';
import type { CommandInput } from '@crewline/protocol/commands';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

export interface DraftTask { key: string; title: string; goal: string; acceptance: Criterion[]; dependsOn: string[]; risk: Risk }
/** The plan as somebody is changing it. `from` is the version they started with. */
export interface PlanDraft { from: number; goal: string; tasks: DraftTask[] }

export const draftFrom = (plan: Plan): PlanDraft => ({ from: plan.version, goal: plan.goal,
  tasks: plan.tasks.map((t) => ({ key: t.key, title: t.title, goal: t.contract.goal, acceptance: t.contract.acceptance.map((c) => ({ ...c })), dependsOn: [...t.dependsOn], risk: t.contract.risk })) });
export const same = (a: PlanDraft, b: PlanDraft): boolean => JSON.stringify(a) === JSON.stringify(b);

const fresh = (taken: readonly string[], letter: string): string => { let n = 1; while (taken.includes(`${letter}${n}`)) n++; return `${letter}${n}`; };
export const editTask = (d: PlanDraft, key: string, patch: Partial<DraftTask>): PlanDraft => ({ ...d, tasks: d.tasks.map((t) => (t.key === key ? { ...t, ...patch } : t)) });
export function addTask(d: PlanDraft): PlanDraft {
  const key = fresh(d.tasks.map((t) => t.key), 't');
  return { ...d, tasks: [...d.tasks, { key, title: '', goal: '', acceptance: [newLine(d)], dependsOn: [], risk: 'normal' }] };
}
/** Whoever waited for it no longer does. */
export const removeTask = (d: PlanDraft, key: string): PlanDraft => ({ ...d, tasks: d.tasks.filter((t) => t.key !== key).map((t) => ({ ...t, dependsOn: t.dependsOn.filter((k) => k !== key) })) });
export const newLine = (d: PlanDraft): Criterion => ({ id: fresh(d.tasks.flatMap((t) => t.acceptance.map((c) => c.id)), 'n'), text: '', proof: 'test' });

/** Tasks that `key` may wait for without anybody waiting in a circle. */
export function mayWaitFor(d: PlanDraft, key: string): DraftTask[] {
  const after = new Set([key]);
  for (let grew = true; grew;) { grew = false; for (const t of d.tasks) if (!after.has(t.key) && t.dependsOn.some((k) => after.has(k))) { after.add(t.key); grew = true; } }
  return d.tasks.filter((t) => !after.has(t.key));
}
type Real = Pick<Task, 'title' | 'phase'>;
/** The task that came of a part of the plan, once there is one. */
export const realOf = <T extends Real>(d: PlanDraft, key: string, tasks: readonly T[]): T | undefined => { const i = d.tasks.findIndex((t) => t.key === key); return tasks.find((t) => t.title === d.tasks[i]?.title) ?? (tasks.length === d.tasks.length ? tasks[i] : undefined); };
/** What a task still waits for. Something that has merged is no reason any more. */
export const stillWaitsFor = (d: PlanDraft, t: DraftTask, tasks: readonly Real[]): string[] => t.dependsOn.filter((k) => realOf(d, k, tasks)?.phase !== 'done');
/** The first thing that is missing, as a sentence, or null when it can be saved. */
export function problemOf(d: PlanDraft): string | null {
  if (!d.goal.trim()) return 'Say what this is for.';
  if (!d.tasks.length) return 'A plan needs at least one task.';
  for (const [i, t] of d.tasks.entries()) {
    const name = t.title.trim() ? `“${t.title.trim()}”` : `Task ${i + 1}`;
    if (!t.title.trim()) return `Task ${i + 1} needs a name.`;
    if (!t.acceptance.some((c) => c.text.trim())) return `Say how you will know that ${name} works.`;
  }
  return null;
}
/** Empty lines are left out, and a task without a description is described by its name. */
export const toCommand = (id: string, d: PlanDraft): CommandInput<'job.editPlan'> => ({ id, planVersion: d.from, goal: d.goal.trim(),
  tasks: d.tasks.map((t) => ({ key: t.key, title: t.title.trim(), goal: t.goal.trim() || t.title.trim(), dependsOn: t.dependsOn, risk: t.risk, acceptance: t.acceptance.filter((c) => c.text.trim()).map((c) => ({ ...c, text: c.text.trim() })) })) });

/** Changes survive going to another tab. They belong to one version: a new plan starts clean. */
const drafts = createStore<Record<string, PlanDraft>>(() => ({}));
export const setPlanDraft = (jobId: string, next: PlanDraft | null): void => drafts.setState((s) => { const { [jobId]: _, ...rest } = s; return next ? { ...rest, [jobId]: next } : rest; }, true);
export function usePlanDraft(job: Job): { draft: PlanDraft; changed: boolean } | null {
  const mine = useStore(drafts, (s) => s[job.id]);
  if (!job.plan) return null;
  const from = draftFrom(job.plan), ours = mine?.from === job.plan.version ? mine : null;
  return { draft: ours ?? from, changed: !!ours && !same(ours, from) };
}
