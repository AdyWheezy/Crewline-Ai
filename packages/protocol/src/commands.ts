import { z } from 'zod';
import type { Change } from './events.ts';
import type { Agent, AgentRole, Attempt, Candidate, Connection, Engine, Invite, Job, LogEntry, Member, Project, ProjectSuggestion, Role, SearchHit, Settings, Step, UsageReport, UpdateStatus, Doctor, FileDiff, FolderList, Task } from './results.ts';

/**
 * Every action and every question, defined once. POST /api/<name> is made from this list, and so are the
 * typed browser client and the permission table. The browser imports only the types, so zod stays on the server.
 *
 * `role` is the least a person needs. An agent can never call any of these: agents have their own five tools (agentTools.ts).
 */
const id = z.string().min(3).max(64).regex(/^[a-z]+_[A-Za-z0-9]+$/);
const line = (max = 200) => z.string().trim().min(1).max(max);
const text = (max = 20_000) => z.string().trim().max(max);
const engine = z.string().regex(/^(claude|codex|opencode|demo|acp:[a-z0-9-]{1,40})$/);
const attachment = z.object({ name: line(200), mime: line(100), data: z.string().max(14_000_000) });
/** Two people deciding at once: the first wins, because the second still holds the old version. */
const version = z.number().int().nonnegative();

export interface Def<I extends z.ZodType, O> { kind: 'do' | 'ask'; role: Role; input: I; out?: O; about: string }
const def = <O>() => <I extends z.ZodType>(kind: 'do' | 'ask', role: Role, about: string, input: I): Def<I, O> => ({ kind, role, about, input });
const none = z.object({}).strict();

export const COMMANDS = {
  // projects
  'folders.list': def<FolderList>()('ask', 'owner', 'Folders on the server, to pick a repository from', z.object({ path: z.string().max(1000).optional() })),
  'project.inspect': def<ProjectSuggestion>()('ask', 'admin', 'Look at a folder or address before adding it', z.object({ source: line(1000) })),
  'project.create': def<Project>()('do', 'admin', 'Add a project', z.object({ name: line(80), source: line(1000), defaultBranch: line(200).optional(),
    setup: text(500).optional(), checks: z.array(z.object({ name: line(60), command: line(500), required: z.boolean().default(true) })).max(20).default([]) })),
  'project.update': def<Project>()('do', 'admin', 'Change a project', z.object({ id, name: line(80).optional(), defaultBranch: line(200).optional(), landing: z.enum(['merge', 'pull_request']).optional(),
    checkWith: z.object({ preset: z.enum(['everything', 'important', 'problems']), protectedPaths: z.array(line(200)).max(50), dependencies: z.boolean() }).partial().optional(),
    setup: z.object({ command: text(500), timeoutSec: z.number().int().min(5).max(3600).default(600) }).nullable().optional(),
    testPaths: z.array(line(200)).max(50).optional(), exclusivePaths: z.array(line(200)).max(50).optional(), notes: z.array(line(500)).max(40).optional(), instructions: text(8000).optional(),
    builderId: id.nullable().optional(), reviewerId: id.nullable().optional(), plannerId: id.nullable().optional() })),
  'project.setCheck': def<Project>()('do', 'admin', 'Add or change a check. Saving it approves it', z.object({ projectId: id, checkId: id.optional(), name: line(60), command: line(500), required: z.boolean().default(true), timeoutSec: z.number().int().min(5).max(3600).default(600) })),
  'project.removeCheck': def<Project>()('do', 'admin', 'Remove a check', z.object({ projectId: id, checkId: id })),
  'project.unfreeze': def<Project>()('do', 'admin', 'Let work merge again', z.object({ id })),
  'project.archive': def<Project>()('do', 'admin', 'Put a project away, or bring it back', z.object({ id, archived: z.boolean() })),

  // jobs
  'job.create': def<Job>()('do', 'member', 'Ask for something', z.object({ projectId: id, ask: line(20_000), planMode: z.enum(['auto', 'always', 'never']).default('auto'), builderId: id.optional(), baseBranch: line(200).optional(), attachments: z.array(attachment).max(8).default([]) })),
  /**
   * 'note' is for information: it never sends back work that is handed in, starts a stopped task or answers a question.
   * 'change' has to be followed: work that waits for a yes goes back too, and so does a plan.
   * Left out, work that is still under way follows it, work that waits for a yes stays as it is, and a plain thank-you changes nothing.
   */
  'job.say': def<null>()('do', 'member', 'Say something in a job. It reaches whoever is working on it', z.object({ jobId: id, taskId: id.optional(), text: line(20_000), intent: z.enum(['note', 'change']).optional(), attachments: z.array(attachment).max(8).default([]) })),
  'job.rename': def<Job>()('do', 'member', 'Rename a job', z.object({ id, title: line(140) })),
  'job.editPlan': def<Job>()('do', 'member', 'Change the plan before it starts', z.object({ id, planVersion: z.number().int(), goal: line(1000).optional(),
    tasks: z.array(z.object({ key: line(20), title: line(140), goal: line(4000), acceptance: z.array(z.object({ id: line(20), text: line(500), proof: z.string().regex(/^(check:.+|test|person)$/) })).min(1).max(12), dependsOn: z.array(line(20)).max(7), risk: z.enum(['low', 'normal', 'high']) })).min(1).max(7).optional() })),
  'job.pause': def<Job>()('do', 'member', 'Pause or carry on', z.object({ id, paused: z.boolean() })),
  'job.drop': def<Job>()('do', 'member', 'Stop a job for good. Branches are kept for 14 days', z.object({ id })),
  'job.budget': def<Job>()('do', 'member', 'Set how much a job may use', z.object({ id, usd: z.number().positive().max(10_000).nullable(), tokens: z.number().int().positive().nullable() })),
  'task.stop': def<Task>()('do', 'member', 'Stop the agent now. Its work is kept', z.object({ id })),
  'task.resume': def<Task>()('do', 'member', 'Start a task again that somebody stopped', z.object({ id })),
  'task.reassign': def<Task>()('do', 'member', 'Give a task to another agent. It carries on from the same work', z.object({ id, builderId: id })),
  'task.drop': def<Task>()('do', 'member', 'Leave a task out', z.object({ id })),
  'task.checkout': def<{ commands: string[]; path: string | null }>()('ask', 'member', 'How to open the work on your own computer', z.object({ id })),

  // needs you
  'decision.answer': def<null>()('do', 'member', 'Decide', z.object({ id, version, option: line(60), text: text().optional(), candidateId: id.optional(),
    comments: z.array(z.object({ path: line(500), line: z.number().int().nullable(), text: line(4000) })).max(100).default([]) })),
  'decision.snooze': def<null>()('do', 'member', 'Set aside until something changes, or until a time', z.object({ id, until: z.iso.datetime().nullable() })),
  'finding.waive': def<null>()('do', 'member', 'Let a finding go', z.object({ reviewId: id, findingId: line(40), reason: line(500) })),
  'landing.revert': def<Job>()('do', 'member', 'Undo a merge with a new commit that reverses it', z.object({ landingId: id })),

  // looking closer
  'run.steps': def<{ steps: Step[]; more: boolean }>()('ask', 'viewer', 'What an agent did', z.object({ runId: id, before: z.number().int().optional(), limit: z.number().int().min(1).max(500).default(200) })),
  'candidate.diff': def<{ files: FileDiff[]; truncated: boolean }>()('ask', 'viewer', 'The changes in a candidate, or since another one', z.object({ id, since: id.optional() })),
  'check.log': def<{ text: string; truncated: boolean }>()('ask', 'viewer', 'The full output of a check', z.object({ id })),
  'history.list': def<{ entries: LogEntry[]; more: boolean }>()('ask', 'viewer', 'What happened, newest first', z.object({ projectId: id.optional(), jobId: id.optional(), before: z.number().int().optional(), limit: z.number().int().min(1).max(200).default(100) })),
  'jobs.list': def<{ jobs: Job[]; tasks: Task[]; more: boolean }>()('ask', 'viewer', 'Jobs that are too old for the snapshot', z.object({ projectId: id.optional(), state: z.enum(['done', 'dropped']).optional(), before: z.iso.datetime().optional(), limit: z.number().int().min(1).max(200).default(50) })),
  'job.load': def<{ changes: Change[] }>()('ask', 'viewer', 'Everything about one job, as rows to put in place', z.object({ id })),
  'project.feed': def<{ changes: Change[]; more: boolean }>()('ask', 'viewer', 'What was said in a project, newest first, as rows to put in place', z.object({ projectId: id, before: id.optional(), limit: z.number().int().min(1).max(300).default(150) })),
  'search': def<{ hits: SearchHit[] }>()('ask', 'viewer', 'Find anything, message text included', z.object({ q: line(200), projectId: id.optional() })),
  'usage.report': def<UsageReport>()('ask', 'viewer', 'What the crew used', z.object({ days: z.number().int().min(1).max(365).default(7), projectId: id.optional() })),

  // crew and engines
  'agent.save': def<Agent>()('do', 'admin', 'Add or change an agent', z.object({ id: id.optional(), name: line(40), role: z.enum(['builder', 'reviewer', 'planner']), engine, model: z.string().trim().max(120).nullable().default(null), effort: z.string().trim().max(40).nullable().default(null), instructions: text(8000).default('') })),
  'agent.pause': def<Agent>()('do', 'admin', 'Pause or carry on', z.object({ id, paused: z.boolean() })),
  'agent.archive': def<Agent>()('do', 'admin', 'Take an agent off the crew', z.object({ id, archived: z.boolean() })),
  'engine.check': def<Engine>()('do', 'admin', 'Look again at what is installed and signed in', z.object({ engine })),
  'engine.save': def<Engine>()('do', 'owner', 'Turn an engine on or off, or set up a custom one. Its command runs on the server', z.object({ engine, enabled: z.boolean(), label: line(40).optional(), command: z.string().max(500).optional(), args: z.array(z.string().max(500)).max(30).optional(), baseUrl: z.url().max(300).optional(), provider: z.string().max(60).optional() })),
  'connection.save': def<Connection>()('do', 'owner', 'Store a key. It is encrypted, and never shown again', z.object({ kind: z.enum(['github', 'anthropic', 'openai', 'google', 'openai-compatible']), label: line(60).optional(), secret: z.string().trim().min(1).max(4000), baseUrl: z.url().max(300).optional() })),
  'connection.test': def<Connection>()('do', 'owner', 'Check that a key works, without running a model', z.object({ id })),
  'connection.remove': def<null>()('do', 'owner', 'Forget a key', z.object({ id })),
  'settings.save': def<Settings>()('do', 'admin', 'Change settings', z.object({ maxRunning: z.number().int().min(1).max(32), maxPerProject: z.number().int().min(1).max(16), quietMinutes: z.number().int().min(2).max(240), dailyBudgetUsd: z.number().positive().nullable(), instructions: text(8000), keepStepsDays: z.number().int().min(1).max(3650), checkUpdates: z.boolean() }).partial()),
  'system.doctor': def<Doctor>()('ask', 'admin', 'Is everything this needs in place', none),
  'system.updates': def<UpdateStatus>()('ask', 'admin', 'Whether there is a newer Crewline, as far as it knows', none),
  'system.checkUpdates': def<UpdateStatus>()('do', 'admin', 'Look now whether there is a newer Crewline', none),
  'system.update': def<UpdateStatus>()('do', 'owner', 'Change to the newer Crewline that was shown. It replaces the program on the server', z.object({ commit: z.string().regex(/^[0-9a-f]{40,64}$/) })),

  // people
  'me.update': def<Member>()('do', 'viewer', 'Change your own name', z.object({ name: line(60) })),
  'member.invite': def<{ url: string; expiresAt: string }>()('do', 'admin', 'Make a link for one person', z.object({ role: z.enum(['admin', 'member', 'viewer']), label: text(60).default('') })),
  'member.invites': def<{ invites: Invite[] }>()('ask', 'admin', 'Invites that nobody has used yet', none),
  'member.cancelInvite': def<{ ok: true }>()('do', 'admin', 'Make an invite stop working', z.object({ id: z.string().length(16).regex(/^[a-f0-9]+$/) })),
  'member.setRole': def<Member>()('do', 'admin', 'Change what someone may do', z.object({ id, role: z.enum(['admin', 'member', 'viewer']) })),
  'member.disable': def<Member>()('do', 'admin', 'Remove someone, or let them back in', z.object({ id, disabled: z.boolean() })),
  'member.signInLink': def<{ url: string; expiresAt: string }>()('do', 'admin', 'A one-time link for someone who is locked out', z.object({ id })),
} as const;

export type CommandName = keyof typeof COMMANDS;
/** Only in the team version. The single-owner version refuses them. */
export const TEAM_COMMANDS: readonly CommandName[] = ['member.invite', 'member.invites', 'member.cancelInvite', 'member.setRole', 'member.disable', 'member.signInLink'];
export type CommandInput<N extends CommandName> = z.input<(typeof COMMANDS)[N]['input']>;
export type CommandParsed<N extends CommandName> = z.output<(typeof COMMANDS)[N]['input']>;
export type CommandOutput<N extends CommandName> = (typeof COMMANDS)[N] extends Def<z.ZodType, infer O> ? O : never;

export type { AgentRole, Attempt, Candidate };
