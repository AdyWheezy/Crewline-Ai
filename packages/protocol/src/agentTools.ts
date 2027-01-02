import { z } from 'zod';

/**
 * What an agent may do to Crewline. None of these can approve, merge, or write to another agent.
 * Offered over MCP (HTTP, or a small stdio bridge), with a token that belongs to one run.
 */
const s = (max: number) => z.string().trim().min(1).max(max);
const criterion = z.object({ id: s(20), text: s(500).describe('Something a person could check'), proof: z.string().regex(/^(check:.+|test|person)$/).describe('"test" for a new test that fails without the change, "check:<id>" for a project check, "person" only if nothing else can show it') });

export const submitPlan = z.object({
  title: s(80).describe('A short name for the job, as a person would say it'),
  goal: s(1000).describe('One or two sentences the person would agree with'),
  acceptance: z.array(criterion).min(1).max(12),
  notDoing: z.array(s(300)).max(10).default([]),
  decisions: z.array(s(500)).max(12).default([]).describe('Shared design questions you settled, so every task agrees'),
  tasks: z.array(z.object({
    key: s(20), title: s(140), goal: s(4000), acceptance: z.array(criterion).min(1).max(12),
    outOfScope: z.array(s(300)).max(10).default([]), expectedPaths: z.array(s(200)).max(30).default([]),
    provides: z.array(z.object({ name: s(80), shape: s(2000) })).max(10).default([]), consumes: z.array(z.object({ name: s(80), from: s(20) })).max(10).default([]),
    dependsOn: z.array(s(20)).max(6).default([]), risk: z.enum(['low', 'normal', 'high']),
  })).min(1).max(7).describe('One task unless the parts are large and can each be merged alone with the checks passing'),
});
export const submitWork = z.object({
  summary: s(1200).describe('What changed and why it matters, in two or three plain sentences for the person who asked'),
  claims: z.array(z.object({
    criterionId: s(20).describe('The id of the criterion, as in your brief'),
    checkId: z.string().max(60).nullable().default(null).describe('The id of the project check that runs the test, as in your brief. Leave it out to use the required checks'),
    files: z.array(s(500)).max(20).default([]).describe('The test files you added or changed for it. Only those count'), note: z.string().max(500).default(''),
  })).max(20).default([]).describe('One for each criterion, with what shows it. Crewline checks each of them itself'),
  startHere: z.array(z.object({ path: s(500), why: s(200) })).max(4).default([]).describe('The one to three files that matter most'),
  answers: z.array(z.object({ findingId: s(40), answer: z.enum(['fixed', 'disputed']), why: s(1000) })).max(40).default([]).describe('One for each blocking finding from the last review'),
  notes: z.array(s(400)).max(3).default([]).describe('Surprises the next agent should know. Added only if this is merged'),
});
export const submitReview = z.object({
  criteria: z.array(z.object({ id: s(20), met: z.boolean(), evidence: s(600) })).max(20),
  findings: z.array(z.object({
    severity: z.enum(['blocking', 'advice']), topic: z.enum(['correctness', 'security', 'data-loss', 'other']).default('correctness'),
    file: z.string().max(500).nullable().default(null), line: z.number().int().nullable().default(null),
    claim: s(1000).describe('What goes wrong, and for which input'),
    evidence: z.object({ kind: z.enum(['failing_command', 'criterion', 'reasoning']), detail: s(1000).describe('For failing_command the exact command of a project check, optionally with one test file after it. For criterion its id first, and then why. Otherwise the reasoning') }),
  })).max(20),
});

export const AGENT_TOOLS = {
  get_brief: { kinds: ['plan', 'build', 'review', 'chat'], about: 'Your brief: the goal, what must be true at the end, project notes, checks and limits.', input: z.object({}) },
  set_checklist: { kinds: ['build'], about: 'Your own short checklist, so people can follow along. Send the whole list each time.', input: z.object({ items: z.array(z.object({ text: s(200), done: z.boolean() })).max(12) }) },
  ask: { kinds: ['plan', 'build'], about: 'Ask the person something only they can settle. With blocking=true your turn ends and you are started again with the answer. With blocking=false carry on with your suggestion.', input: z.object({ question: s(1000), options: z.array(s(200)).max(5).default([]), suggested: z.string().max(200).nullable().default(null), why: s(600), blocking: z.boolean().default(true) }) },
  submit: { kinds: ['build'], about: 'Hand in your committed work. Crewline then runs the project checks itself. Refused if anything is uncommitted.', input: submitWork },
  submit_plan: { kinds: ['plan'], about: 'Hand in the plan. This ends your turn.', input: submitPlan },
  submit_review: { kinds: ['review'], about: 'Hand in your review. Findings only: there is no approve or reject.', input: submitReview },
  report_blocked: { kinds: ['build', 'plan'], about: 'Say that you cannot go on, what you tried, and what would help.', input: z.object({ reason: s(1000), tried: z.array(s(400)).max(10).default([]) }) },
} as const;
export type AgentToolName = keyof typeof AGENT_TOOLS;
export type SubmitPlan = z.output<typeof submitPlan>;
export type SubmitWork = z.output<typeof submitWork>;
export type SubmitReview = z.output<typeof submitReview>;
