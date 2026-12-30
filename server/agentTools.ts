import { z } from 'zod';
import { MODEL_GUIDE } from './models.ts';
import type { Agent, Card, Run } from './store.ts';
import { roleIn } from './store.ts';
import type { Runtime } from './runtime.ts';
import type { Permission } from './rbac.ts';

/**
 * Crewline's own tools, given to every agent run as an in-process MCP server.
 * Each call is checked here against the calling agent's role; the instructions
 * an agent gets are guidance, these checks are the rules.
 */

export type ToolCtx = {
  runtime: Runtime;
  run: Run;
  agent: Agent;
  /** Set when the agent posts, so the runtime knows whether to post the final answer itself. */
  posted: { value: boolean };
  /** Aborted when a remote agent's request goes away. */
  signal?: AbortSignal;
};

export type ToolDef = {
  name: string;
  description: string;
  shape: z.ZodRawShape;
  /** local: every agent that runs inside Crewline (not remote agents). lookin: only while the lead checks on a long run. */
  who: 'all' | 'lead' | 'worker' | 'remote' | 'ops' | 'local' | 'lookin';
  handler: (ctx: ToolCtx, args: any) => Promise<string>;
};

const cardId = z.string().describe('The card id, like CHK-12');

async function mustCard(ctx: ToolCtx, id: string): Promise<Card> {
  const card = await ctx.runtime.store.getCard(String(id).toUpperCase());
  if (!card) throw new Error(`There is no card ${id}.`);
  await mustReach(ctx, card.p);
  return card;
}

/** Remote agents only see and touch their own project. */
function inScope(ctx: ToolCtx, projectId: string): void {
  if (ctx.agent.isRemote && projectId !== ctx.agent.projectId) throw new Error('You only have access to your own project.');
}

/** An agent given no access to a project can't read or change anything in it, from any conversation. */
async function mustReach(ctx: ToolCtx, projectId: string): Promise<void> {
  inScope(ctx, projectId);
  if (roleIn(await ctx.runtime.store.getProject(projectId), ctx.agent) === 'none') throw new Error("You don't have access to that project.");
}

/** Privileged tools: the agent may only use them when the person it is acting for could do the same. */
async function needOrigin(ctx: ToolCtx, permission: Permission, what: string): Promise<void> {
  if (await ctx.runtime.originCan(ctx.run.origin, permission)) return;
  throw new Error(`You were asked to do this by someone who isn't allowed to ${what}, so you can't do it for them. Only the owner can ask for this.`);
}

async function scopedProject(ctx: ToolCtx, key?: string) {
  const project = await ctx.runtime.projectFor(ctx.run, key);
  await mustReach(ctx, project.id);
  return project;
}

export const TOOLS: ToolDef[] = [
  {
    name: 'post_message',
    description: 'Post a message. Without card_id it replies where you were asked; with card_id it posts in that card\'s thread. Set notify_owner to mention the owner when you need their attention.',
    shape: {
      text: z.string().min(1).max(6000).describe('Short and concrete. Markdown **bold** and `code` work.'),
      card_id: cardId.optional(),
      notify_owner: z.boolean().optional(),
    },
    who: 'all',
    handler: async (ctx, a) => {
      const rt = ctx.runtime;
      const target = a.card_id ? { scope: 'card:' + (await mustCard(ctx, a.card_id)).id, parent: null } : { scope: ctx.run.scope, parent: ctx.run.parent };
      const owner = a.notify_owner ? await rt.store.ownerId() : null;
      await rt.store.postMessage(target.scope, target.parent, ctx.agent.id, (owner ? `@{${owner}} ` : '') + a.text);
      if (target.scope === ctx.run.scope && target.parent === ctx.run.parent) ctx.posted.value = true;
      return 'Posted.';
    },
  },
  {
    name: 'read_board',
    description: 'List the cards on a project board with their column and assignee, plus the team and who is busy.',
    shape: { project_key: z.string().optional().describe('Defaults to the current project') },
    who: 'all',
    handler: async (ctx, a) => ctx.runtime.describeBoard(await scopedProject(ctx, a.project_key)),
  },
  {
    name: 'read_thread',
    description: 'Read the recent messages in a card\'s thread, or in the thread you were asked in.',
    shape: { card_id: cardId.optional() },
    who: 'all',
    handler: async (ctx, a) => {
      const card = a.card_id ? await mustCard(ctx, a.card_id) : null;
      return ctx.runtime.describeThread(card ? 'card:' + card.id : ctx.run.scope, card ? null : ctx.run.parent, 60);
    },
  },
  {
    name: 'view_diff',
    description: 'Show the code change submitted on a card, compared with the main branch.',
    shape: { card_id: cardId },
    who: 'all',
    handler: async (ctx, a) => ctx.runtime.cardDiff(await mustCard(ctx, a.card_id)),
  },
  {
    name: 'create_card',
    description: 'Create a card in the Backlog. Returns its id.',
    shape: {
      title: z.string().min(3).max(120),
      description: z.string().max(4000).optional().describe('What to do and how to know it is done'),
      project_key: z.string().optional().describe('Defaults to the current project'),
    },
    who: 'all',
    handler: async (ctx, a) => {
      const project = await scopedProject(ctx, a.project_key);
      const card = await ctx.runtime.store.createCard({ projectId: project.id, title: a.title, desc: a.description ?? '', who: null, col: 'backlog', createdBy: ctx.agent.id });
      await ctx.runtime.system(card.id, `${ctx.agent.name} created this card.`);
      return `Created ${card.id}.`;
    },
  },
  {
    name: 'update_card',
    description: 'Edit a card\'s title or description, or move it between Backlog and In progress. Use submit_for_review to move work to Review; only the owner or the Project Manager can approve to Done.',
    shape: {
      card_id: cardId,
      column: z.enum(['backlog', 'doing']).optional(),
      title: z.string().min(3).max(120).optional(),
      description: z.string().max(4000).optional(),
    },
    who: 'all',
    handler: async (ctx, a) => {
      const card = await mustCard(ctx, a.card_id);
      if (card.col === 'done') throw new Error(`${card.id} is already done.`);
      if (card.col === 'verify' && a.column) throw new Error(`${card.id} is merged and in Verify. Only finish_verification, or a person, moves it on.`);
      await ctx.runtime.store.updateCard(card.id, { col: a.column, title: a.title, desc: a.description });
      return `Updated ${card.id}.`;
    },
  },
  {
    name: 'set_progress',
    description: 'Keep the checklist for a card you are working on: your plan as short steps, each marked done or not. Call it when you start, and again as steps finish, always with the whole list. People see it as the card\'s progress.',
    shape: {
      card_id: cardId,
      steps: z.array(z.object({ title: z.string().min(1).max(120).describe('One short step, like "Add the migration"'), done: z.boolean() })).min(1).max(12),
    },
    who: 'all',
    handler: async (ctx, a) => ctx.runtime.setProgress(ctx.agent, await mustCard(ctx, a.card_id), a.steps),
  },
  {
    name: 'submit_for_review',
    description: 'Submit your finished, committed work on a card. Crewline pushes your branch and moves the card to Review for the Project Manager.',
    shape: {
      card_id: cardId,
      summary: z.string().min(10).max(4000).describe('What you changed, why, and how you checked it'),
    },
    who: 'worker',
    handler: async (ctx, a) => ctx.runtime.submitForReview(ctx.agent, await mustCard(ctx, a.card_id), a.summary, ctx.run.origin),
  },
  {
    name: 'assign_and_start',
    description: 'Assign a card to one of your agents and start their work on it right away.',
    shape: {
      card_id: cardId,
      agent_id: z.string().describe('The agent id from read_board, like atlas'),
      instructions: z.string().min(10).max(6000).describe('Concrete instructions for this card'),
    },
    who: 'lead',
    handler: async (ctx, a) => ctx.runtime.assignAndStart(ctx.agent, await mustCard(ctx, a.card_id), String(a.agent_id).toLowerCase(), a.instructions, ctx.run.origin),
  },
  {
    name: 'approve_card',
    description: 'Approve a card in Review: Crewline merges its branch into the main branch and moves it to Done. Not allowed on cards flagged for the owner.',
    shape: { card_id: cardId, rationale: z.string().min(5).max(2000).describe('Why this is safe to merge') },
    who: 'lead',
    handler: async (ctx, a) => ctx.runtime.leadApprove(ctx.agent, await mustCard(ctx, a.card_id), a.rationale, ctx.run.origin),
  },
  {
    name: 'request_changes',
    description: 'Send a card in Review back to its agent with feedback. They start on it right away.',
    shape: { card_id: cardId, feedback: z.string().min(10).max(6000) },
    who: 'lead',
    handler: async (ctx, a) => ctx.runtime.leadRequestChanges(ctx.agent, await mustCard(ctx, a.card_id), a.feedback, ctx.run.origin),
  },
  {
    name: 'flag_for_human',
    description: 'Mark a card as needing the owner\'s approval and tell them why. Use this for anything important or risky.',
    shape: { card_id: cardId, reason: z.string().min(10).max(2000) },
    who: 'lead',
    handler: async (ctx, a) => ctx.runtime.flagForHuman(ctx.agent, await mustCard(ctx, a.card_id), a.reason),
  },
  {
    name: 'create_agent',
    description: 'Add an agent to your team. It reports to you and you can assign it cards right away. Use it when the owner asks, or when the work needs a skill nobody on the team has.',
    shape: {
      name: z.string().min(1).max(40).describe('A short first name, like Nova. It is how people @mention the agent.'),
      role: z.string().min(1).max(60).describe('Like "Data agent" or "Mobile agent"'),
      instructions: z.string().min(20).max(8000).describe('What the agent focuses on and how it should work'),
      writes_code: z.boolean().optional().describe('Gives it its own branch and shell in the repository. Default true.'),
      model: z.string().optional().describe(`A Claude model id, chosen for the work: ${MODEL_GUIDE}. Defaults to the workspace default.`),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      await needOrigin(ctx, 'agents.manage', 'add agents');
      const rt = ctx.runtime;
      const model = a.model || (await rt.store.settings()).defaultModel;
      const agent = await rt.createAgent({ name: a.name, role: a.role, instructions: a.instructions, canCode: a.writes_code ?? true, model }, ctx.agent.id);
      await rt.store.postMessage(ctx.run.scope, ctx.run.parent, 'system', `${ctx.agent.name} added ${agent.name} (${agent.role}, ${agent.model}) to the team.`);
      await rt.store.audit(ctx.agent.id, 'agent.created', agent.id, ctx.run.origin ? `asked by ${ctx.run.origin}` : '');
      return `Added ${agent.name} with id ${agent.id}. Assign them cards with assign_and_start.`;
    },
  },
  {
    name: 'update_agent',
    description: 'Change an agent that reports to you: name, role, instructions, model, whether it writes code, or its max turns per run.',
    shape: {
      agent_id: z.string().describe('The agent id from read_board'),
      name: z.string().min(1).max(40).optional(),
      role: z.string().min(1).max(60).optional(),
      instructions: z.string().min(20).max(8000).optional().describe('Replaces the instructions completely'),
      writes_code: z.boolean().optional(),
      model: z.string().optional().describe(`A Claude model id: ${MODEL_GUIDE}`),
      max_turns: z.number().int().min(5).max(300).optional(),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      await needOrigin(ctx, 'agents.manage', 'change agents');
      const rt = ctx.runtime;
      const target = await rt.mustManage(ctx.agent, a.agent_id);
      const agent = await rt.editAgent(target.id, {
        name: a.name, role: a.role, instructions: a.instructions, canCode: a.writes_code, model: a.model, maxTurns: a.max_turns,
      });
      const changed = [a.name && 'name', a.role && 'role', a.instructions && 'instructions', a.writes_code !== undefined && 'coding access', a.model && 'model', a.max_turns && 'max turns'].filter(Boolean).join(', ');
      await rt.store.postMessage(ctx.run.scope, ctx.run.parent, 'system', `${ctx.agent.name} updated ${agent.name}${changed ? `: ${changed}` : ''}.`);
      await rt.store.audit(ctx.agent.id, 'agent.edited', agent.id, ctx.run.origin ? `asked by ${ctx.run.origin}` : '');
      return `Updated ${agent.name}.`;
    },
  },
  {
    name: 'request_shell_access',
    description: "Ask the owner to give one of your coding agents full shell access in its sandbox, so commands Claude Code would refuse (like scripts) can run. Use it only when an agent is blocked by refused commands. Nothing changes until a person approves.",
    shape: {
      agent_id: z.string().describe('The agent id from read_board'),
      reason: z.string().min(10).max(1000).describe('What the agent was blocked on, and why it needs this'),
    },
    who: 'lead',
    handler: async (ctx, a) => ctx.runtime.requestShellAccess(ctx.agent, ctx.run, a.agent_id, a.reason),
  },
  {
    name: 'remove_agent',
    description: 'Remove an agent that reports to you. Its running work stops and its open cards become unassigned.',
    shape: {
      agent_id: z.string().describe('The agent id from read_board'),
      reason: z.string().min(5).max(500),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      await needOrigin(ctx, 'agents.manage', 'remove agents');
      const rt = ctx.runtime;
      const target = await rt.mustManage(ctx.agent, a.agent_id);
      await rt.removeAgent(target.id);
      await rt.store.postMessage(ctx.run.scope, ctx.run.parent, 'system', `${ctx.agent.name} removed ${target.name} from the team: ${a.reason}`);
      await rt.store.audit(ctx.agent.id, 'agent.removed', target.id, ctx.run.origin ? `asked by ${ctx.run.origin}` : '');
      return `Removed ${target.name}.`;
    },
  },
  {
    name: 'invite_remote_agent',
    description: "Invite a remote agent (for example, a Claude Code session on someone else's machine) to one project. You write its briefing; the owner hands it the invite, which carries its connection details. Its tasks wait until it connects.",
    shape: {
      name: z.string().min(1).max(40).describe('A short first name, like Remy. It is how people @mention the agent.'),
      role: z.string().min(1).max(60).describe('Like "iOS agent" or "Research agent"'),
      project_key: z.string().describe('The one project it joins, like CHK'),
      briefing: z.string().min(50).max(8000).describe('Everything it should know before its first task: the project, its job, how you want it to work, and what to ask about. Write it to the agent, in the second person.'),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      await needOrigin(ctx, 'agents.manage', 'invite remote agents');
      const rt = ctx.runtime;
      const project = await rt.store.projectByKey(String(a.project_key));
      if (!project) throw new Error(`There is no project with the key ${a.project_key}.`);
      const agent = await rt.createAgent({
        name: a.name, role: a.role, model: 'remote', instructions: '', canCode: false,
        isRemote: true, projectId: project.id, briefing: a.briefing,
      }, ctx.agent.id);
      await rt.store.postMessage(ctx.run.scope, ctx.run.parent, 'system',
        `${ctx.agent.name} invited ${agent.name} (${agent.role}) as a remote agent for ${project.name}. The owner can copy the invite prompt from ${agent.name}'s profile.`);
      await rt.store.audit(ctx.agent.id, 'remote-agent.added', agent.id, ctx.run.origin ? `asked by ${ctx.run.origin}` : '');
      return `Created the remote agent ${agent.name} (id ${agent.id}) for ${project.name}. Tell the owner to open ${agent.name}'s profile and use "Copy invite prompt", then paste it into the remote session. You can assign it cards in ${project.name} now; they wait until it connects.`;
    },
  },
  {
    name: 'set_channel_agent',
    description: 'Add an agent to a channel, or take it out. Agents answer mentions and can talk to each other only in channels they are in.',
    shape: {
      channel: z.string().describe('The channel name, like general'),
      agent_id: z.string().describe('The agent id from read_board'),
      member: z.boolean().describe('true to add the agent, false to remove it'),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      await needOrigin(ctx, 'agents.manage', 'change which agents are in a channel');
      return ctx.runtime.setChannelAgent(ctx.agent, a.channel, a.agent_id, a.member);
    },
  },
  {
    name: 'ask_agent',
    description: "Write to another agent where people can see it, and wake it to answer. By default the message goes in the project's discussion; give a channel to use one you are both in. Use it to ask a question, hand something over, or get a second opinion.",
    shape: {
      agent_id: z.string().describe('The agent id from read_board, like scout'),
      message: z.string().min(5).max(4000).describe('What you need from them, with enough context to act on'),
      channel: z.string().optional().describe('A channel you are both in, like standup. Leave out to use the project discussion.'),
    },
    who: 'all',
    handler: async (ctx, a) => ctx.runtime.askAgent(ctx.agent, ctx.run, a.agent_id, a.message, a.channel),
  },
  {
    name: 'list_machines',
    description: 'List the machines you can ask to run commands on.',
    shape: {},
    who: 'ops',
    handler: async (ctx) => ctx.runtime.ops.describeMachines(),
  },
  {
    name: 'request_ssh_command',
    description: 'Run one command on a machine over SSH. Routine commands run now and the output comes back to you. Installing anything new, connecting anywhere new (other hosts, keys, remotes, firewall, tunnels, users) and pushing or merging code wait for the owner; when that happens, stop and you are woken with the output or the reason it was denied. Every command is logged.',
    shape: {
      machine: z.string().describe('The machine name from list_machines'),
      command: z.string().min(1).max(4000).describe('The exact command to run, as one shell line'),
      reason: z.string().min(10).max(1000).describe('What this command does and why, in plain language. It is logged, and shown to the owner when approval is needed.'),
      timeout_minutes: z.number().int().min(1).max(20).optional().describe('How long it may run before it is stopped. Default 5. Set it for long jobs, like a full test suite, rather than polling with sleep.'),
    },
    who: 'ops',
    handler: async (ctx, a) => ctx.runtime.ops.request(ctx.agent, ctx.run, a.machine, a.command, a.reason, a.timeout_minutes),
  },
  {
    name: 'sync_repo',
    description: "Put a project's code on a machine. Crewline pushes the branch from its own copy of the repository over SSH, so the machine needs no GitHub access and you never handle a GitHub token. The folder is created (and git-initialised) if missing; the branch lands at refs/remotes/crewline/<branch> there and is checked out, detached, unless checkout=false. Run builds, restarts and tests with request_ssh_command afterwards. Logged like any command.",
    shape: {
      machine: z.string().describe('The machine name from list_machines'),
      path: z.string().min(1).max(200).describe("The folder on the machine: absolute like /srv/app, or relative to the login user's home like ClientCanopy"),
      branch: z.string().optional().describe("The branch to copy. Defaults to the project's main branch; a card's branch is crewline/<card id>."),
      project_key: z.string().optional().describe('The project key, like CC. Leave out on a card or in a project discussion.'),
      checkout: z.boolean().optional().describe('Check the code out after copying (default true). If the folder has local changes, the checkout fails and nothing is lost.'),
      reason: z.string().min(10).max(1000).describe('Why, in plain language. It is logged.'),
    },
    who: 'ops',
    handler: async (ctx, a) => ctx.runtime.ops.syncRepo(ctx.agent, ctx.run, { machine: a.machine, path: a.path, branch: a.branch, projectKey: a.project_key, checkout: a.checkout, reason: a.reason }),
  },
  {
    name: 'run_check',
    description: "Run one of the project's named checks (tests, a build, browser tests) on a branch, in a fresh throwaway copy, and get the result: passed or failed, and the end of the output. The result is also posted in this thread. Use this to test work instead of claiming results. The checks are listed with your task, or call list_checks.",
    shape: {
      name: z.string().describe('The check name, like unit-tests'),
      branch: z.string().optional().describe("The branch to check: the default branch (left out), or a card's branch like crewline/WEB-22 once its work is submitted"),
      again: z.boolean().optional().describe('Run it even if it already passed on this exact commit, or keeps hitting its time limit. Leave out normally.'),
      project_key: z.string().optional().describe('The project key, like WEB. Leave out on a card or in a project thread.'),
    },
    who: 'local',
    handler: async (ctx, a) => { await scopedProject(ctx, a.project_key); return ctx.runtime.checks.run(ctx.agent, ctx.run, a.project_key, a.name, a.branch, a.again === true); },
  },
  {
    name: 'list_checks',
    description: "List a project's named checks, and the ones waiting for approval.",
    shape: { project_key: z.string().optional().describe('The project key, like WEB. Leave out on a card or in a project thread.') },
    who: 'local',
    handler: async (ctx, a) => ctx.runtime.checks.describe(await scopedProject(ctx, a.project_key)),
  },
  {
    name: 'propose_check',
    description: "Propose a new named check for the project (or a change to one): a fixed command, run from the repository root, that any agent can then run with run_check. The owner approves it. Use the command the project's CI or README uses, including any install step (like npm ci).",
    shape: {
      name: z.string().describe('A short name: lowercase letters, numbers and dashes, like unit-tests or browser'),
      command: z.string().min(1).max(2000).describe('The exact shell command, run from the repository root'),
      description: z.string().max(500).describe('One line: what it checks'),
      timeout_minutes: z.number().int().min(1).max(20).optional().describe('How long it may run (default 10, at most 20)'),
      reason: z.string().min(10).max(1000).describe('Why this check is needed, and anything the machine needs for it'),
      project_key: z.string().optional().describe('The project key, like WEB. Leave out on a card or in a project thread.'),
    },
    who: 'local',
    handler: async (ctx, a) => ctx.runtime.checks.propose(ctx.agent, ctx.run, a.project_key,
      { name: a.name, command: a.command, description: a.description, timeoutMinutes: a.timeout_minutes }, a.reason),
  },
  {
    name: 'propose_skill',
    description: "Suggest installing a Claude Code skill (a folder with a SKILL.md, such as a design skill) from a GitHub repository, for agents to use. The owner reviews and installs it on the Skills page, and chooses which agents get it.",
    shape: {
      url: z.string().min(10).max(400).describe('The GitHub repository, like https://github.com/owner/repo'),
      agents: z.array(z.string()).max(20).optional().describe('Which agents should use it, by name'),
      reason: z.string().min(10).max(1000).describe('What the skill is for and why the team needs it'),
    },
    who: 'lead',
    handler: async (ctx, a) => {
      const { url } = ctx.runtime.skills.source(a.url);
      const body = `${ctx.agent.name} suggests installing a skill: ${url.replace(/\.git$/, '')}`;
      await ctx.runtime.store.postMessage(ctx.run.scope, ctx.run.scope.startsWith('card:') ? null : ctx.run.parent, 'system',
        `${body}${a.agents?.length ? ` for ${a.agents.join(', ')}` : ''}. ${a.reason.trim()}\n\nThe owner can review and install it on the Skills page.`);
      for (const id of await ctx.runtime.store.approverIds()) await ctx.runtime.store.notify(id, 'approval', ctx.run.scope, null, null, ctx.agent.id, body);
      await ctx.runtime.store.audit(ctx.agent.id, 'skill.proposed', '', url);
      return 'Suggested. The owner reviews it on the Skills page and picks which agents use it.';
    },
  },
  {
    name: 'update_verify_steps',
    description: "Rewrite how a project's merged cards are verified, when you've learned a faster or more reliable way (for example, the smoke tests instead of the full suite for small UI changes, or timeout_minutes for the e2e suite). The change is posted in the project discussion with the old and new steps, and logged. Give the complete new steps, not just the change.",
    shape: {
      steps: z.string().min(20).max(4000).describe('The complete new verify steps'),
      reason: z.string().min(10).max(1000).describe('What you learned and why this is better'),
      project_key: z.string().optional().describe('The project key, like CC. Leave out on a card.'),
    },
    who: 'ops',
    handler: async (ctx, a) => ctx.runtime.updateVerifySteps(ctx.agent, ctx.run, a.project_key, a.steps, a.reason),
  },
  {
    name: 'finish_verification',
    description: 'Finish checking a merged card in Verify. passed=true moves it to Done; passed=false sends it back to the agent who built it, with your notes.',
    shape: {
      card_id: cardId,
      passed: z.boolean().describe('true if the change works on staging, false if something is wrong with it'),
      notes: z.string().min(10).max(4000).describe('What you checked and what you saw; when it failed, exactly what is wrong'),
    },
    who: 'ops',
    handler: async (ctx, a) => ctx.runtime.finishVerify(await mustCard(ctx, a.card_id), ctx.agent.id, !!a.passed, a.notes),
  },
  {
    name: 'judge_run',
    description: 'Say whether the work you were asked to check on is getting somewhere or going in circles. Going in circles stops it, and you then decide what happens to its card.',
    shape: {
      going_in_circles: z.boolean().describe('true stops the work. Only when it repeats itself without learning anything new; slow or long work is false.'),
      why: z.string().min(10).max(500).describe('One or two plain sentences people will read: what it has got done, or what it keeps repeating.'),
    },
    who: 'lookin',
    handler: async (ctx, a) => ctx.runtime.judgeRun(ctx.agent, ctx.run, a.going_in_circles, a.why),
  },
  {
    name: 'wait_for_task',
    description: 'Get your next task from Crewline, waiting up to wait_seconds (default 45) for one to arrive. If you already have a task in progress, it returns that one again.',
    shape: { wait_seconds: z.number().int().min(1).max(90).optional() },
    who: 'remote',
    handler: async (ctx, a) => ctx.runtime.waitForTask(ctx.agent, a.wait_seconds ?? 45, ctx.signal),
  },
  {
    name: 'report_progress',
    description: "Say what you just did on your machine. Call it after each real step (a command, a fix, a test run) and at least every 10 minutes: Crewline can't see your work, and stops a task it hears nothing about. People can watch these steps, so never include secrets. It doesn't post in the thread.",
    shape: {
      did: z.string().min(3).max(1000).describe('One concrete step: the command you ran, or the file you changed and how'),
      result: z.string().max(2000).optional().describe('What came of it, like the error or "12 tests pass"'),
      failed: z.boolean().optional().describe("true if the step didn't work"),
      quiet_minutes: z.number().int().min(1).max(120).optional().describe('Only when your next step is long (a big build or test run): how many minutes it may take before you can report again'),
    },
    who: 'remote',
    handler: async (ctx, a) => ctx.runtime.reportProgress(ctx.agent, ctx.run, { did: a.did, result: a.result, failed: a.failed, quietMinutes: a.quiet_minutes }),
  },
  {
    name: 'complete_task',
    description: "Finish your current task. If you haven't replied with post_message, the summary is posted as your reply.",
    shape: { summary: z.string().min(5).max(6000).describe('What you did and the result') },
    who: 'remote',
    handler: async (ctx, a) => ctx.runtime.completeTask(ctx.agent, a.summary),
  },
];

/** What a look at a long run may use: reading, and its one answer. */
const LOOK_TOOLS = ['judge_run', 'read_thread', 'view_diff'];

export function toolsFor(agent: Agent, kind = ''): ToolDef[] {
  if (kind === 'lookin') return TOOLS.filter((t) => LOOK_TOOLS.includes(t.name));
  return TOOLS.filter((t) =>
    t.who === 'all'
    || (t.who === 'lead' && agent.isLead)
    || (t.who === 'worker' && !agent.isLead)
    || (t.who === 'remote' && agent.isRemote)
    || (t.who === 'ops' && agent.isOps)
    || (t.who === 'local' && !agent.isRemote));
}
