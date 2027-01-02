import type { Criterion, Plan, Project, SubmitPlan } from './types.ts';
import { isGlob, matches, matchesAny } from './text.ts';

type Tasks = { key: string; dependsOn: string[] }[];
/** Every task a task waits for, however far back. Null when it goes round in a circle. */
export function allBefore(tasks: Tasks): Map<string, Set<string>> | null {
  const out = new Map<string, Set<string>>(), by = new Map(tasks.map((t) => [t.key, t])), open = new Set<string>();
  const visit = (key: string): Set<string> | null => {
    const had = out.get(key);
    if (had) return had;
    if (open.has(key)) return null;
    open.add(key);
    const all = new Set<string>();
    for (const d of by.get(key)?.dependsOn ?? []) { const more = visit(d); if (!more) return null; all.add(d); for (const m of more) all.add(m); }
    open.delete(key);
    out.set(key, all);
    return all;
  };
  for (const t of tasks) if (!visit(t.key)) return null;
  return out;
}

/** What is wrong with a plan, in words the planner can act on. Empty when it's sound. */
export function planProblems(plan: Pick<SubmitPlan, 'tasks' | 'acceptance'>, project: Pick<Project, 'checks' | 'exclusivePaths'>): string[] {
  const out: string[] = [], keys = plan.tasks.map((t) => t.key), approved = project.checks.filter((c) => c.approvedBy);
  if (plan.tasks.length > 7) out.push('A plan has seven tasks at most. Put parts together.');
  for (const k of new Set(keys.filter((k, i) => keys.indexOf(k) !== i))) out.push(`Two tasks have the key ${k}.`);
  for (const t of plan.tasks) for (const d of t.dependsOn) if (!keys.includes(d) || d === t.key) out.push(`${t.key} depends on ${d}, which isn't another task in this plan.`);
  const proofs = (who: string, list: Criterion[] | SubmitPlan['acceptance']): void => {
    const ids = list.map((c) => c.id);
    if (new Set(ids).size !== ids.length) out.push(`${who} uses the same criterion id twice.`);
    for (const c of list) {
      if (c.proof === 'test' && !approved.length) out.push(`${who}, ${c.id}: this project has no check that runs tests, so a test proves nothing here. Use "person".`);
      else if (c.proof.startsWith('check:') && !approved.some((k) => `check:${k.id}` === c.proof)) out.push(`${who}, ${c.id}: there is no check called ${c.proof.slice(6)}. ${approved.length ? `There is ${approved.map((k) => `check:${k.id} (${k.name})`).join(', ')}.` : 'This project has none.'}`);
    }
  };
  proofs('The job', plan.acceptance);
  for (const t of plan.tasks) proofs(t.key, t.acceptance);
  if (out.length) return out;

  const before = allBefore(plan.tasks);
  if (!before) return ['Some tasks wait for each other in a circle.'];
  const owners = new Map<string, string>();
  for (const t of plan.tasks) for (const p of t.provides) {
    if (owners.has(p.name)) out.push(`Both ${owners.get(p.name)} and ${t.key} provide ${p.name}. One of them has to own it.`);
    owners.set(p.name, t.key);
  }
  for (const t of plan.tasks) for (const c of t.consumes) {
    if (owners.get(c.name) !== c.from) out.push(`${t.key} needs ${c.name} from ${c.from}, but ${c.from} doesn't say it provides that.`);
    else if (!before.get(t.key)!.has(c.from)) out.push(`${t.key} needs ${c.name} from ${c.from}, so it has to depend on ${c.from}.`);
  }
  plan.tasks.forEach((a, i) => plan.tasks.slice(i + 1).forEach((b) => {
    if (before.get(a.key)!.has(b.key) || before.get(b.key)!.has(a.key)) return;
    const shared = clash(a.expectedPaths, b.expectedPaths, project.exclusivePaths);
    if (shared) out.push(`${a.key} and ${b.key} both change ${shared}. Put them in one task, or make one depend on the other.`);
  }));
  return out;
}

/** A file both name outright, or a path the project says only one task at a time may touch. */
export function clash(a: string[], b: string[], exclusive: string[]): string | null {
  const touches = (paths: string[], rule: string): boolean => paths.some((p) => p === rule || matches(rule, p) || (isGlob(p) && !isGlob(rule) && matches(p, rule)));
  return a.find((p) => !isGlob(p) && b.includes(p)) ?? exclusive.find((rule) => touches(a, rule) && touches(b, rule)) ?? null;
}

export function toPlan(input: SubmitPlan, project: Pick<Project, 'checkWith'>, version: number): Plan {
  const proof = (c: SubmitPlan['acceptance'][number]): Criterion => ({ id: c.id, text: c.text, proof: c.proof as Criterion['proof'] });
  return {
    version, goal: input.goal, acceptance: input.acceptance.map(proof), decisions: input.decisions, notDoing: input.notDoing, approvedBy: null,
    tasks: input.tasks.map((t) => ({ key: t.key, title: t.title, dependsOn: [...new Set([...t.dependsOn, ...t.consumes.map((c) => c.from)])], contract: {
      goal: t.goal, acceptance: t.acceptance.map(proof), outOfScope: t.outOfScope, expectedPaths: t.expectedPaths, provides: t.provides, consumes: t.consumes,
      // A planner can call something risky, but it can't talk down a path the project protects.
      risk: t.expectedPaths.some((p) => matchesAny(project.checkWith.protectedPaths, p)) ? 'high' : t.risk,
    } })),
  };
}

/** Without a planner the request itself is the task, and only the person who asked can say whether it's met. */
export function onePlan(ask: string, title: string, version: number): Plan {
  const acceptance: Criterion[] = [{ id: 'A1', text: ask.length > 480 ? `${ask.slice(0, 480)}…` : ask, proof: 'person' }];
  return { version, goal: title, acceptance, decisions: [], notDoing: [], approvedBy: null,
    tasks: [{ key: 'T1', title, dependsOn: [], contract: { goal: ask, acceptance, outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: 'normal' } }] };
}
