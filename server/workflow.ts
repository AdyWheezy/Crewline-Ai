import type { Git } from './git.ts';
import type { Runtime, Target } from './runtime.ts';
import { projectGithubKey, workspaceGithubKey } from './secrets.ts';
import { can } from './rbac.ts';
import type { Permission } from './rbac.ts';
import type { Agent, Card, Msg, Project, Store } from './store.ts';
import { roleIn, COLUMNS, HttpError, agentByHandle } from './store.ts';

/**
 * What people do, and which agent each message wakes.
 *
 * Agents run on the owner's Claude subscription, and the owner starts agent work. Who a message goes to:
 *   - agents it mentions (@Atlas, @ProjectManager, @pm)
 *   - in a card's thread, the agent assigned to the card
 *   - a new thread in a project, with no mention: the lead (Project Manager)
 *   - a reply with no mention: the agent that last spoke in that thread
 */

const COLUMN_NAMES: Record<string, string> = { backlog: 'Backlog', doing: 'In progress', review: 'Review', verify: 'Verify', done: 'Done' };
const cardTarget = (cardId: string): Target => ({ scope: 'card:' + cardId, parent: null });

export class Workflow {
  private store: Store;
  private runtime: Runtime;
  private git: Git;

  constructor(store: Store, runtime: Runtime, git: Git) {
    this.store = store;
    this.runtime = runtime;
    this.git = git;
  }

  // ---------- conversation ----------

  async humanPost(userId: string, scope: string, parent: number | null, text: string): Promise<Msg> {
    const message = await this.store.postMessage(scope, parent, userId, text);
    this.route(message, userId).catch((err) => console.error('routing error:', err));
    return message;
  }

  private async route(message: Msg, userId: string): Promise<void> {
    const agents = (await this.store.agents()).filter((a) => !a.archived);
    const mentionedIn = (text: string): Agent[] => {
      const found: Agent[] = [];
      for (const m of text.matchAll(/@([A-Za-z][A-Za-z0-9-]*)/g)) {
        const a = agentByHandle(agents, m[1]);
        if (a && !found.includes(a)) found.push(a);
      }
      return found;
    };
    // Who a reply with no mention is for: the agent that spoke last in the thread, or was last asked for in it.
    const lastInvolved = (thread: Msg[]): Agent[] => {
      for (const m of [...thread].reverse()) {
        if (m.id === message.id) continue;
        const author = agents.find((a) => a.id === m.author);
        if (author) return [author];
        if (m.author.startsWith('u_')) {
          const asked = mentionedIn(m.text);
          if (asked.length) return asked;
        }
      }
      return [];
    };
    const mentioned = mentionedIn(message.text);
    // A message addressed to a person and no agent is between people.
    const toPerson = /@\{/.test(message.text);
    const card = message.scope.startsWith('card:') ? await this.store.getCard(message.scope.slice(5)) : null;
    let recipients: Agent[] = mentioned;
    if (!recipients.length && !toPerson) {
      const lead = agents.find((a) => a.isLead);
      if (card) {
        // A card's thread: whoever is in the conversation, else the agent the card belongs to, else the lead.
        recipients = lastInvolved(await this.store.threadMessages(message.scope, null, 40));
        if (!recipients.length) {
          const assigned = card.who ? agents.find((a) => a.id === card.who) : undefined;
          recipients = assigned ? [assigned] : lead && !(card.who && card.who.startsWith('u_')) ? [lead] : [];
        }
      } else if (message.parent === null && message.scope.startsWith('p:')) {
        recipients = lead ? [lead] : [];
      } else if (message.parent !== null) {
        recipients = lastInvolved(await this.store.threadMessages(message.scope, message.parent, 40));
      }
    }
    if (!recipients.length) return;

    if (!(await this.canStartAgents(userId))) {
      const owner = await this.store.ownerId();
      await this.store.postMessage(message.scope, card ? null : message.parent ?? message.id, 'system',
        `Agents here run on ${owner ? `@{${owner}}` : 'the owner'}'s Claude subscription. Only the owner can start agent work.`);
      return;
    }
    const target: Target = card ? cardTarget(card.id) : { scope: message.scope, parent: message.parent ?? message.id };
    for (const agent of recipients) {
      await this.runtime.enqueue({ agentId: agent.id, cardId: card?.id ?? null, target, kind: 'chat', task: message.text, requestedBy: userId, origin: userId });
    }
  }

  // ---------- projects ----------

  async createProject(userId: string, input: { name: string; key: string; desc: string }): Promise<Project> {
    const project = await this.store.createProject(userId, input);
    await this.store.postMessage('p:' + project.id, null, 'system', `@{${userId}} created this project.`);
    return project;
  }

  async setRepo(userId: string, projectId: string, input: { repoUrl: string; defaultBranch: string }): Promise<Project> {
    await this.mustCan(userId, 'settings.manage', 'link repositories');
    const project = await this.store.getProject(projectId);
    if (!project) throw new HttpError(404, "That project doesn't exist.");
    const repoUrl = this.git.normalizeRepoUrl(input.repoUrl);
    const defaultBranch = input.defaultBranch.trim() || 'main';
    if (!this.git.validBranch(defaultBranch)) throw new HttpError(400, "That branch name isn't valid.");
    await this.store.audit(userId, 'project.repo', projectId, repoUrl ? `${repoUrl} (${defaultBranch})` : 'unlinked');
    return (await this.store.updateProject(projectId, { repoUrl, defaultBranch }))!;
  }

  /** Saves a GitHub token for the workspace (projectId null) or one project. An empty token removes it. */
  async setGithubToken(userId: string, projectId: string | null, token: string): Promise<void> {
    await this.mustCan(userId, 'settings.manage', 'manage GitHub tokens');
    if (projectId && !(await this.store.getProject(projectId))) throw new HttpError(404, "That project doesn't exist.");
    const value = token.trim();
    if (value) await this.runtime.secrets.checkGithubToken(value);
    await this.runtime.secrets.set(projectId ? projectGithubKey(projectId) : workspaceGithubKey, value || null);
    await this.store.audit(userId, value ? 'github-token.saved' : 'github-token.removed', projectId ?? '', projectId ? 'for one project' : 'for the workspace');
  }

  async testRepo(userId: string, projectId: string): Promise<string> {
    await this.mustCan(userId, 'settings.manage', 'test repository access');
    const project = await this.store.getProject(projectId);
    if (!project) throw new HttpError(404, "That project doesn't exist.");
    if (!project.repoUrl) throw new HttpError(400, 'Link a repository first.');
    const repo = await this.runtime.repo(project);
    try {
      return await this.git.testAccess(repo);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(400, `Crewline couldn't reach the repository. Check the address and that the GitHub token can access it. (${err instanceof Error ? err.message : err})`);
    }
  }

  // ---------- cards ----------

  async createCard(userId: string, projectId: string, title: string): Promise<Card> {
    const card = await this.store.createCard({ projectId, title, who: null, col: 'backlog', createdBy: userId });
    await this.runtime.system(card.id, `@{${userId}} created this card.`);
    return card;
  }

  async updateCard(userId: string, cardId: string, patch: { col?: string; who?: string | null; title?: string; desc?: string }): Promise<Card> {
    let card = await this.mustGetCard(cardId);
    if (patch.title !== undefined || patch.desc !== undefined) {
      card = (await this.store.updateCard(cardId, { title: patch.title, desc: patch.desc })) ?? card;
    }
    if (patch.who !== undefined && (patch.who ?? null) !== card.who) card = await this.assign(userId, card, patch.who);
    if (patch.col !== undefined && patch.col !== card.col) card = await this.move(userId, card, patch.col);
    return card;
  }

/** Deletes a card for good. */
  async deleteCard(userId: string, cardId: string): Promise<void> {
    await this.mustCan(userId, 'settings.manage', 'delete cards');
    const card = await this.mustGetCard(cardId);
    await this.runtime.deleteCard(card, userId);
    await this.store.audit(userId, 'card.deleted', card.id, card.title.slice(0, 200));
  }

  /** The owner can delete any message, an agent's too. Deleting a thread's first message deletes its replies. */
  async deleteMessage(userId: string, id: number): Promise<number[]> {
    await this.mustCan(userId, 'workspace.write', 'delete messages');
    const msg = await this.store.getMessage(id);
    if (!msg) throw new HttpError(404, "That message doesn't exist.");
    const removed = (await this.store.deleteMessage(id))!;
    if (msg.author !== userId) await this.store.audit(userId, 'message.deleted', msg.scope, `by ${msg.author}: ${msg.text.slice(0, 200)}`);
    return removed.ids;
  }

  /** Moves a finished card into the archive, or back onto the board. */
  async archiveCard(cardId: string, archived: boolean): Promise<Card> {
    const card = await this.mustGetCard(cardId);
    if (archived && card.col !== 'done') throw new HttpError(400, 'Only cards that are Done can be archived.');
    await this.store.setArchived([cardId], archived);
    return (await this.store.getCard(cardId))!;
  }

  /** Archives every finished card on a project's board. */
  async archiveDone(userId: string, projectId: string): Promise<number> {
    if (!(await this.store.getProject(projectId))) throw new HttpError(404, "That project doesn't exist.");
    const cards = await this.store.setArchived(await this.store.doneOnBoard({ projectId }), true);
    if (cards.length) await this.store.audit(userId, 'cards.archived', projectId, `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`);
    return cards.length;
  }

  /** A person signs off: merge the branch, if any, and move the card to Done. */
  async approve(userId: string, cardId: string): Promise<Card> {
    const card = await this.mustGetCard(cardId);
    await this.mustCan(userId, 'work.approve', 'approve work');
    if (card.col === 'done') return card;
    if (card.col === 'verify') {
      await this.runtime.finishVerify(card, userId, true, '');
      return (await this.store.getCard(cardId))!;
    }
    await this.runtime.completeCard(card, userId);
    return (await this.store.getCard(cardId))!;
  }

  async requestChanges(userId: string, cardId: string): Promise<Card> {
    const card = await this.mustGetCard(cardId);
    if (card.col === 'verify') {
      await this.mustCan(userId, 'work.approve', 'approve work');
      await this.runtime.finishVerify(card, userId, false, `${await this.who(userId)} sent your merged change back from Verify.`);
      return (await this.store.getCard(cardId))!;
    }
    const updated = (await this.store.updateCard(cardId, { col: 'doing', approvedBy: null, needsHuman: false, flagReason: '' }))!;
    await this.runtime.system(cardId, `@{${userId}} requested changes.`);
    const agent = card.who ? await this.store.getAgent(card.who) : null;
    if (agent && !agent.isLead && (await this.canStartAgents(userId))) {
      await this.runtime.enqueue({
        agentId: agent.id, cardId, target: cardTarget(cardId), kind: 'changes', requestedBy: userId, origin: userId,
        task: `${await this.who(userId)} requested changes. Read the card thread for what they want; if they haven't said yet, ask them briefly and stop.`,
      });
    }
    return updated;
  }

  private async move(userId: string, card: Card, col: string): Promise<Card> {
    if (!COLUMNS.includes(col)) throw new HttpError(400, "That column doesn't exist.");
    const agentOwned = !!card.who && !!(await this.store.getAgent(card.who));
    if (col === 'verify' && card.col !== 'verify') throw new HttpError(400, 'Cards reach Verify on their own, when they are approved and merged in a project that checks merged work.');
    if (card.col === 'verify' && col === 'done') return this.approve(userId, card.id);
    if (card.col === 'verify') return this.requestChanges(userId, card.id);
    if (col === 'done' && agentOwned) return this.approve(userId, card.id);
    if (card.col === 'review' && col === 'doing' && agentOwned) return this.requestChanges(userId, card.id);
    const updated = (await this.store.updateCard(card.id, { col, approvedBy: col === 'done' ? userId : null }))!;
    await this.runtime.system(card.id, `@{${userId}} moved this to ${COLUMN_NAMES[col]}.`);
    return updated;
  }

  private async assign(userId: string, card: Card, who: string | null): Promise<Card> {
    const agent = who ? await this.store.getAgent(who) : null;
    if (who && (!agent || agent.archived) && !(await this.store.userExists(who))) throw new HttpError(400, "That person or agent doesn't exist.");
    if (agent) {
      const project = await this.store.getProject(card.p);
      const role = roleIn(project, agent);
      if (role !== 'work') throw new HttpError(400, role === 'none' ? `${agent.name} has no access to ${project?.name ?? 'this project'}. Change that in the project's settings, or pick another agent.` : `${agent.name} can only read in ${project?.name ?? 'this project'}, so it can't take cards there. Change that in the project's settings, or pick another agent.`);
    }
    const toAgent = !!agent && !card.col.startsWith('done');
    const updated = (await this.store.updateCard(card.id, { who, col: toAgent && card.col === 'backlog' && !agent!.isLead ? 'doing' : undefined }))!;
    const whom = agent ? agent.name : who ? `@{${who}}` : null;
    await this.runtime.system(card.id, whom ? `@{${userId}} assigned this to ${whom}.` : `@{${userId}} unassigned this card.`);
    if (agent && toAgent) {
      if (!(await this.canStartAgents(userId))) {
        await this.runtime.system(card.id, `Only the owner can start agent work, so ${agent.name} won't start until they do.`);
      } else {
        const by = await this.who(userId);
        await this.runtime.enqueue({
          agentId: agent.id, cardId: card.id, target: cardTarget(card.id), requestedBy: userId, origin: userId,
          kind: agent.isLead ? 'plan' : 'work',
          task: agent.isLead
            ? `${by} gave you this card. Break it into cards for your agents and start them, or explain what you need to know first.`
            : `${by} assigned this card to you. Do the work it describes.`,
        });
      }
    }
    return updated;
  }

  // ---------- agents ----------

  async setPaused(userId: string, agentId: string, paused: boolean): Promise<Agent> {
    await this.mustCan(userId, 'agents.manage', 'pause or resume agents');
    const agent = await this.store.updateAgent(agentId, { paused });
    if (!agent) throw new HttpError(404, "That agent doesn't exist.");
    await this.store.audit(userId, paused ? 'agent.paused' : 'agent.resumed', agentId);
    if (!paused) this.runtime.pump();
    return agent;
  }

  async createAgent(userId: string, input: { name: string; role: string; model: string; instructions: string; canCode: boolean }): Promise<Agent> {
    await this.mustCan(userId, 'agents.manage', 'create agents');
    const agent = await this.runtime.createAgent(input);
    await this.store.audit(userId, 'agent.created', agent.id, `${agent.role}, ${agent.model}`);
    return agent;
  }

  async editAgent(userId: string, agentId: string, patch: Partial<{ name: string; role: string; model: string; instructions: string; canCode: boolean; maxTurns: number; plainEnglish: boolean }>): Promise<Agent> {
    await this.mustCan(userId, 'agents.manage', 'edit agents');
    const agent = await this.runtime.editAgent(agentId, patch);
    await this.store.audit(userId, 'agent.edited', agentId, Object.keys(patch).join(', '));
    return agent;
  }

  async removeAgent(userId: string, agentId: string): Promise<void> {
    await this.mustCan(userId, 'agents.manage', 'remove agents');
    await this.runtime.removeAgent(agentId);
    await this.store.audit(userId, 'agent.removed', agentId);
  }

  private async canStartAgents(userId: string): Promise<boolean> {
    const role = await this.store.userRole(userId);
    return !!role && can(role, 'agents.talk');
  }

  private async who(_userId: string): Promise<string> {
    return 'The owner';
  }

  async setVerify(userId: string, projectId: string, verify: boolean, steps: string): Promise<Project> {
    await this.mustCan(userId, 'settings.manage', 'change how merged work is checked');
    if (!(await this.store.getProject(projectId))) throw new HttpError(404, "That project doesn't exist.");
    const project = (await this.store.updateProject(projectId, { verify, verifySteps: steps.trim() }))!;
    await this.store.audit(userId, 'project.verify', projectId, verify ? 'Dev-Ops verifies merged cards' : 'merged cards go straight to Done');
    return project;
  }

  /** Every action is checked here: only the owner's account may act. */
  async mustCan(userId: string, permission: Permission, what: string): Promise<void> {
    const role = await this.store.userRole(userId);
    if (!role || !can(role, permission)) throw new HttpError(403, `Only the owner can ${what}.`);
  }

  private async mustGetCard(cardId: string): Promise<Card> {
    const card = await this.store.getCard(cardId);
    if (!card) throw new HttpError(404, "That card doesn't exist.");
    return card;
  }
}
