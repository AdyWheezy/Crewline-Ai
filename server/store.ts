import type { Db } from './db.ts';
import { MODELS } from './models.ts';
import { DEFAULT_SETTINGS } from './db.ts';
import type { Hub } from './hub.ts';

export type Msg = { id: number; scope: string; parent: number | null; author: string; text: string; ts: number };
export type Card = {
  id: string; p: string; title: string; desc: string; col: string; who: string | null;
  tags: string[]; approvedBy: string | null; created: number;
  branch: string | null; needsHuman: boolean; reviewNote: string; flagReason: string;
  /** The commit its branch was at when it was submitted: the one reviewed, and the only one that can merge. */
  submittedSha: string | null;
  /** The merge commit the card landed as in the project's branch (git revert -m 1 <it> undoes the card). */
  mergedSha: string | null;
  /** When the card was moved to the archive, or null while it's on the board. */
  archived: number | null;
  /** While a merged card is in Verify, the agent or person who built it (the card is with Dev-Ops then). */
  builtBy: string | null;
  /** When the card last changed. */
  updated: number;
  /** The checklist the agent working the card keeps: its plan, ticked off as it goes. */
  subtasks: Subtask[];
};
export type Subtask = { t: string; done: boolean };
/** One of the Claude plan's limits: how much of it is used (0 to 1, when known), and when it starts over. */
export type Limit = { type: string; status: string; used: number | null; resets: number | null; at: number };
/** One thing an agent did in a run: something it said, a tool it called, or what the tool answered. */
export type RunStep = { id: number; runId: number; seq: number; kind: 'text' | 'tool' | 'result' | 'note'; tool: string | null; text: string; ok: boolean | null; ts: number };
/** What one run used of one model. */
export type Usage = { model: string; input: number; output: number; cacheRead: number; cacheWrite: number; requests: number; cost: number };
export type Agent = {
  id: string; name: string; ini: string; role: string; model: string; status: string; task: string | null;
  paused: boolean; instructions: string; reportsTo: string | null; isLead: boolean; canCode: boolean;
  maxTurns: number; archived: boolean; order: number;
  /** Replies in short, everyday language. */
  plainEnglish: boolean;
  /** 'standard': Claude Code's own checks on shell commands. 'full': any command inside its sandbox. 'requested': the lead asked for full. */
  shellAccess: string;
  shellRequest: string;
  /** Remote agents run on another machine and collect their tasks over MCP. */
  isRemote: boolean; projectId: string | null; briefing: string; lastSeen: number | null; hasToken: boolean;
  /** The Dev-Ops agent: asks to run commands on machines, each approved by the owner. */
  isOps: boolean;
  /** A stable number per agent; in the sandbox each agent runs as its own system user derived from it. */
  num: number;
};
export type PublicUser = { id: string; name: string; color: string; role: string };
export type Project = { id: string; key: string; name: string; desc: string; created: number; repoUrl: string; defaultBranch: string;
  /** Merged cards go to Verify, where Dev-Ops checks them on staging before they count as Done. */
  verify: boolean; verifySteps: string;
  /** Rules for every agent working in this project: added to the workspace's, or (ownInstructions) used in their place. */
  instructions: string; ownInstructions: boolean;
  /** Agents limited here: 'read' (answers and reviews, takes no cards) or 'none'. Anyone not listed works here. */
  agentRoles: Record<string, 'read' | 'none'>;
  /** Skills no agent uses in this project. */
  skillsOff: string[] };
/** What an agent may do in a project. */
export type AgentRole = 'work' | 'read' | 'none';
/** The lead, Dev-Ops and remote agents aren't limited this way: they have their own rules about where they act. */
export function roleIn(project: Pick<Project, 'agentRoles'> | null | undefined, agent: Pick<Agent, 'id' | 'isLead' | 'isOps' | 'isRemote'>): AgentRole {
  if (!project || agent.isLead || agent.isOps || agent.isRemote) return 'work';
  const role = project.agentRoles[agent.id];
  return role === 'read' || role === 'none' ? role : 'work';
}
/** A run that keeps being cut off by restarts may be what causes them, so after this many it is not started again. */
export const MAX_RESTARTS = 3;
/** A named check: a fixed command agents run on a branch to test work. Proposed by agents, approved by the owner. */
export type Skill = {
  name: string; description: string; sourceUrl: string; path: string; commit: string; files: number; bytes: number; license: string;
  /** The skills-only plugin folder agents load it from. */
  dir: string; note: string; installedBy: string | null; installed: number;
  /** The agents that use it. With `everyone`, all of them do. */
  agents: string[]; everyone: boolean;
};

export type Check = {
  id: number; projectId: string; name: string; command: string; description: string; timeoutMinutes: number;
  status: 'active' | 'proposed' | 'declined'; proposedBy: string | null; decidedBy: string | null; reason: string; created: number;
};
export type Channel = { id: string; name: string; desc: string; created: number; agents: string[]; createdBy: string | null };
export type Notification = { id: number; kind: string; scope: string; root: number | null; cardId: string | null; author: string; text: string; ts: number; read: boolean };
export type AuditEntry = { id: number; at: number; actor: string; action: string; target: string; detail: string };
export type Run = {
  id: number; agentId: string; cardId: string | null; scope: string; parent: number | null; kind: string; task: string;
  status: string; sessionId: string | null; model: string | null; requestedBy: string | null; turns: number | null;
  error: string | null; summary: string | null; created: number; started: number | null; ended: number | null;
  /** The person at the start of the chain of requests that led to this run, if any. Their role limits what the run may do. */
  origin: string | null;
  /** How many agent-to-agent messages deep this run is. */
  hops: number;
  /** When the agent last did something in this run, and how many steps it has taken. */
  lastStep: number | null; steps: number;
  /** How many times a restart cut this run off and it went back in the queue. */
  restarts: number;
};
export type Settings = typeof DEFAULT_SETTINGS;

export const COLUMNS = ['backlog', 'doing', 'review', 'verify', 'done'];

/** How an agent is @mentioned: its name with everything but letters and digits removed. */
export const handleOf = (name: string): string => name.replace(/[^A-Za-z0-9]/g, '');

/** Finds an agent by @handle: its id, its handle, or its first name. */
export function agentByHandle(agents: Agent[], handle: string): Agent | undefined {
  const h = handleOf(handle).toLowerCase();
  return agents.find((a) => a.id === handle.toLowerCase() || handleOf(a.name).toLowerCase() === h)
    ?? agents.find((a) => handleOf(a.name.split(/\s+/)[0]).toLowerCase() === h);
}
const MESSAGE_LIMIT = 5000;
/** How many of a discussion's latest threads a browser is sent when it opens; earlier ones are sent a page at a time, when asked for. */
export const FEED_THREADS = 30;
const FEED_PAGE = 60;
/** A discussion's threads, numbered from the newest. */
const NUMBERED_ROOTS = `select id, scope, row_number() over (partition by scope order by id desc) as n from messages where parent_id is null and scope not like 'card:%'`;

/** An error whose message is safe to show to the person who caused it. */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Row = Record<string, any>;
const ms = (v: unknown): number => (v instanceof Date ? v.getTime() : new Date(String(v)).getTime());
const msOrNull = (v: unknown): number | null => (v ? ms(v) : null);

const toMsg = (r: Row): Msg => ({ id: r.id, scope: r.scope, parent: r.parent_id ?? null, author: r.author, text: r.body, ts: ms(r.created_at) });
const toCard = (r: Row): Card => ({
  id: r.id, p: r.project_id, title: r.title, desc: r.description, col: r.col, who: r.who ?? null,
  tags: r.tags ?? [], approvedBy: r.approved_by ?? null, created: ms(r.created_at),
  branch: r.branch ?? null, needsHuman: !!r.needs_human, reviewNote: r.review_note ?? '', flagReason: r.flag_reason ?? '',
  submittedSha: r.submitted_sha ?? null, mergedSha: r.merged_sha ?? null, archived: msOrNull(r.archived_at), builtBy: r.built_by ?? null,
  updated: ms(r.updated_at ?? r.created_at), subtasks: Array.isArray(r.subtasks) ? r.subtasks : [],
});
const toStep = (r: Row): RunStep => ({ id: Number(r.id), runId: r.run_id, seq: r.seq, kind: r.kind, tool: r.tool ?? null, text: r.body, ok: r.ok ?? null, ts: ms(r.created_at) });
const toAgent = (r: Row): Agent => ({
  id: r.id, name: r.name, ini: r.initials, role: r.role, model: r.model, status: r.status, task: r.task ?? null,
  paused: r.paused, instructions: r.instructions ?? '', reportsTo: r.reports_to ?? null, isLead: !!r.is_lead,
  canCode: !!r.can_code, maxTurns: r.max_turns ?? 60, archived: !!r.archived, order: r.sort, plainEnglish: !!r.plain_english, shellAccess: r.shell_access ?? 'standard', shellRequest: r.shell_request ?? '',
  isRemote: !!r.is_remote, projectId: r.project_id ?? null, briefing: r.briefing ?? '', lastSeen: msOrNull(r.last_seen),
  hasToken: !!r.token_hash, num: r.num ?? 0, isOps: !!r.is_ops,
});
const toUser = (r: Row): PublicUser => ({ id: r.id, name: r.name, color: r.color, role: r.role });
const toProject = (r: Row): Project => ({
  id: r.id, key: r.key, name: r.name, desc: r.description, created: ms(r.created_at),
  repoUrl: r.repo_url ?? '', defaultBranch: r.default_branch ?? 'main',
  verify: !!r.verify, verifySteps: r.verify_steps ?? '',
  instructions: r.instructions ?? '', ownInstructions: !!r.own_instructions, agentRoles: r.agent_roles ?? {}, skillsOff: r.skills_off ?? [],
});
const PROJECTS = 'select p.* from projects p';
const toSkill = (r: any): Skill => ({
  name: r.name, description: r.description, sourceUrl: r.source_url, path: r.path, commit: r.commit_sha, files: r.files, bytes: r.bytes, license: r.license,
  dir: r.dir, note: r.note, installedBy: r.installed_by ?? null, installed: ms(r.installed_at), agents: r.agents ?? [], everyone: !!r.everyone,
});
const SKILLS = `select s.*, coalesce((select array_agg(a.agent_id order by a.agent_id) from agent_skills a where a.skill_name = s.name), '{}') as agents from skills s`;
const toCheck = (r: Row): Check => ({
  id: r.id, projectId: r.project_id, name: r.name, command: r.command, description: r.description, timeoutMinutes: r.timeout_minutes,
  status: r.status, proposedBy: r.proposed_by ?? null, decidedBy: r.decided_by ?? null, reason: r.reason ?? '', created: ms(r.created_at),
});
const toChannel = (r: Row): Channel => ({
  id: r.id, name: r.name, desc: r.description, created: ms(r.created_at), agents: r.agents ?? [], createdBy: r.created_by ?? null,
});
const CHANNELS = `select c.*, coalesce((select json_agg(ca.agent_id order by ca.agent_id) from channel_agents ca where ca.channel_id = c.id), '[]'::json) as agents from channels c`;
const toNote = (r: Row): Notification => ({
  id: r.id, kind: r.kind, scope: r.scope, root: r.root_id ?? null, cardId: r.card_id ?? null, author: r.author, text: r.body,
  ts: ms(r.created_at), read: !!r.read_at,
});
const toRun = (r: Row): Run => ({
  id: r.id, agentId: r.agent_id, cardId: r.card_id ?? null, scope: r.scope, parent: r.parent_id ?? null, kind: r.kind,
  task: r.task, status: r.status, sessionId: r.session_id ?? null, model: r.model ?? null, requestedBy: r.requested_by ?? null,
  turns: r.turns ?? null, error: r.error ?? null, summary: r.summary ?? null,
  created: ms(r.created_at), started: msOrNull(r.started_at), ended: msOrNull(r.ended_at),
  origin: r.origin ?? null, hops: r.hops ?? 0, lastStep: msOrNull(r.last_step_at), steps: r.steps ?? 0, restarts: r.restarts ?? 0,
});

/**
 * A run and a card as they are sent when a browser opens the workspace. Pages show only the first line of what
 * a run was asked, and an archived card's text only when someone opens it, so the rest isn't sent up front.
 */
const briefRun = (r: Run): Run => ({ ...r, summary: null, task: (r.task.replace(/@\{[^}]*\}/g, '').split('\n').find((l) => l.trim()) ?? '').slice(0, 240) });
const briefCard = (c: Card): Card => (c.archived ? { ...c, desc: '', reviewNote: '' } : c);

/** Builds "a = $2, b = $3" from a patch whose keys are column names. */
function setClause(patch: Record<string, unknown>, offset = 1): { sql: string; values: unknown[] } {
  const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
  return { sql: keys.map((k, i) => `${k} = $${i + offset + 1}`).join(', '), values: keys.map((k) => patch[k]) };
}

/** Reads and writes workspace data. Every write is broadcast to all connected browsers. */
export class Store {
  db: Db;
  hub: Hub;

  constructor(db: Db, hub: Hub) {
    this.db = db;
    this.hub = hub;
  }

  /** Everything a browser needs to draw the workspace. */
  async snapshot() {
    const [users, agents, projects, channels, cards, messages, runs, checks, skills, deeper, settings, ownerId] = await Promise.all([
      this.db.query('select id, name, color, role from users order by created_at'),
      this.db.query('select * from agents order by sort'),
      this.db.query(`${PROJECTS} order by created_at`),
      this.db.query(`${CHANNELS} order by c.created_at, c.id`),
      this.db.query('select * from cards order by created_at, id'),
      // What a browser can show without being asked: each discussion's latest threads, and the threads of
      // cards on a board. Earlier threads, and the threads of archived cards, are fetched when someone opens them.
      this.db.query(`with roots as (${NUMBERED_ROOTS}), shown as (select id from roots where n <= ${FEED_THREADS})
        select * from (
          select m.* from messages m
          where (m.scope like 'card:%' and not exists (select 1 from cards c where c.archived_at is not null and 'card:' || c.id = m.scope))
             or (m.scope not like 'card:%' and (m.id in (select id from shown) or m.parent_id in (select id from shown)))
          order by m.id desc limit ${MESSAGE_LIMIT}
        ) recent order by id`),
      this.db.query('select * from (select * from runs order by id desc limit 300) recent order by id'),
      this.db.query(`select * from project_checks where status in ('active', 'proposed') order by project_id, name, id`),
      this.db.query(`${SKILLS} order by s.name`),
      this.db.query(`with roots as (${NUMBERED_ROOTS}) select scope from roots where n = ${FEED_THREADS + 1}`),
      this.settings(),
      this.ownerId(),
    ]);
    return {
      users: users.map(toUser),
      agents: agents.map(toAgent),
      projects: projects.map(toProject),
      channels: channels.map(toChannel),
      cards: cards.map(toCard).map(briefCard),
      checks: checks.map(toCheck),
      skills: skills.map(toSkill),
      models: MODELS,
      messages: messages.map(toMsg),
      // Discussions with earlier threads than the ones sent here.
      more: deeper.map((r) => r.scope as string),
      runs: runs.map(toRun).map(briefRun),
      settings,
      ownerId,
      online: this.hub.online(),
    };
  }

  /** A card and its whole thread, or a page of a discussion's threads from before the given one, with their replies. */
  async messagesOf(scope: string, before?: number): Promise<{ messages: Msg[]; more: boolean; card?: Card | null }> {
    if (scope.startsWith('card:')) {
      const [rows, card] = await Promise.all([
        this.db.query(`select * from (select * from messages where scope = $1 order by id desc limit ${MESSAGE_LIMIT}) recent order by id`, [scope]),
        this.getCard(scope.slice(5)),
      ]);
      return { messages: rows.map(toMsg), more: false, card };
    }
    const roots = await this.db.query(
      `select id from messages where scope = $1 and parent_id is null and ($2::int is null or id < $2::int) order by id desc limit ${FEED_PAGE + 1}`,
      [scope, before ?? null],
    );
    const page = roots.slice(0, FEED_PAGE);
    if (!page.length) return { messages: [], more: false };
    // The page's threads are next to each other, so they and their replies are the ones whose thread falls in its range.
    const rows = await this.db.query(
      'select * from messages where scope = $1 and coalesce(parent_id, id) between $2 and $3 order by id',
      [scope, page[page.length - 1].id, page[0].id],
    );
    return { messages: rows.map(toMsg), more: roots.length > FEED_PAGE };
  }

  /** One thread: the message that started it and its replies. */
  async thread(rootId: number): Promise<Msg[]> {
    const rows = await this.db.query('select * from messages where id = $1 or parent_id = $1 order by id', [rootId]);
    return rows.map(toMsg);
  }

  // ---- checks ----

  /** A project's checks: the active ones, and with proposed true those waiting for a decision too. */
  async checks(projectId: string, proposed = false): Promise<Check[]> {
    const rows = await this.db.query(`select * from project_checks where project_id = $1 and status in ('active'${proposed ? ", 'proposed'" : ''}) order by name, id`, [projectId]);
    return rows.map(toCheck);
  }

  /** Whether a check hit its time limit in each of its last runs, counted since this version of it was approved. Runs cut off by a restart or a stop don't count. */
  async checkStuck(check: Check, runs: number): Promise<boolean> {
    const rows = await this.db.query(
      `select a.detail from audit_log a join project_checks c on c.id = $1
       where a.action = 'check.run' and a.target = c.project_id and starts_with(a.detail, c.name || ' on ') and a.detail not like '%(exit code null)' and a.at >= coalesce(c.decided_at, c.created_at)
       order by a.id desc limit $2`, [check.id, runs]);
    return rows.length === runs && rows.every((r: Row) => /: stopped after \d+ minutes$/.test(r.detail));
  }

  async getCheck(id: number): Promise<Check | null> {
    const rows = await this.db.query('select * from project_checks where id = $1', [id]);
    return rows[0] ? toCheck(rows[0]) : null;
  }

  /** Adds a check. An active one replaces the active check of the same name. */
  async addCheck(projectId: string, input: { name: string; command: string; description: string; timeoutMinutes: number }, status: 'active' | 'proposed', by: string, reason = ''): Promise<Check> {
    if (status === 'active') await this.db.query(`delete from project_checks where project_id = $1 and name = $2 and status = 'active'`, [projectId, input.name]);
    const rows = await this.db.query(
      `insert into project_checks (project_id, name, command, description, timeout_minutes, status, proposed_by, decided_by, reason, decided_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [projectId, input.name, input.command, input.description, input.timeoutMinutes, status, by, status === 'active' ? by : null, reason, status === 'active' ? new Date() : null],
    );
    await this.announceChecks(projectId);
    return toCheck(rows[0]);
  }

  /** Approves (it replaces any active check of the same name) or declines a proposed check. */
  async decideCheck(id: number, approve: boolean, by: string): Promise<Check> {
    const check = await this.getCheck(id);
    if (!check || check.status !== 'proposed') throw new HttpError(404, 'That check is not waiting for a decision.');
    if (approve) await this.db.query(`delete from project_checks where project_id = $1 and name = $2 and status = 'active'`, [check.projectId, check.name]);
    const rows = await this.db.query('update project_checks set status = $2, decided_by = $3, decided_at = now() where id = $1 returning *', [id, approve ? 'active' : 'declined', by]);
    await this.announceChecks(check.projectId);
    return toCheck(rows[0]);
  }

  async deleteCheck(id: number): Promise<Check | null> {
    const rows = await this.db.query('delete from project_checks where id = $1 returning *', [id]);
    if (!rows[0]) return null;
    const check = toCheck(rows[0]);
    await this.announceChecks(check.projectId);
    return check;
  }

  private async announceChecks(projectId: string): Promise<void> {
    this.hub.broadcast({ type: 'checks', projectId, checks: await this.checks(projectId, true) });
  }

  // ---- skills ----

  async skills(): Promise<Skill[]> {
    return (await this.db.query(`${SKILLS} order by s.name`)).map(toSkill);
  }

  async getSkill(name: string): Promise<Skill | null> {
    const rows = await this.db.query(`${SKILLS} where s.name = $1`, [name]);
    return rows[0] ? toSkill(rows[0]) : null;
  }

  /** The skills an agent uses. */
  async agentSkills(agentId: string): Promise<Skill[]> {
    return (await this.db.query(`${SKILLS} where s.name in (select skill_name from agent_skills where agent_id = $1) order by s.name`, [agentId])).map(toSkill);
  }

  /** The skills a run loads: the agent's own and the ones everyone has, less any the project turns off. */
  async skillsFor(agentId: string, off: string[] = []): Promise<Skill[]> {
    const rows = await this.db.query(`${SKILLS} where s.everyone or s.name in (select skill_name from agent_skills where agent_id = $1) order by s.name`, [agentId]);
    return rows.map(toSkill).filter((k) => !off.includes(k.name));
  }

  async setSkillEveryone(name: string, everyone: boolean): Promise<void> {
    await this.db.query('update skills set everyone = $2 where name = $1', [name, everyone]);
    await this.announceSkills();
  }

  /** Adds a skill, or replaces it (a new commit) keeping the agents that use it. */
  async putSkill(k: Omit<Skill, 'installed' | 'agents' | 'everyone'>): Promise<Skill> {
    await this.db.query(
      `insert into skills (name, description, source_url, path, commit_sha, files, bytes, license, dir, note, installed_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (name) do update set description = excluded.description, source_url = excluded.source_url, path = excluded.path, commit_sha = excluded.commit_sha,
         files = excluded.files, bytes = excluded.bytes, license = excluded.license, dir = excluded.dir, note = excluded.note, installed_by = excluded.installed_by, installed_at = now()`,
      [k.name, k.description, k.sourceUrl, k.path, k.commit, k.files, k.bytes, k.license, k.dir, k.note, k.installedBy],
    );
    await this.announceSkills();
    return (await this.getSkill(k.name))!;
  }

  async deleteSkill(name: string): Promise<void> {
    await this.db.query('delete from skills where name = $1', [name]);
    await this.announceSkills();
  }

  /** Sets which skills an agent uses. */
  async setAgentSkills(agentId: string, names: string[]): Promise<void> {
    await this.db.query('delete from agent_skills where agent_id = $1', [agentId]);
    for (const name of names) await this.db.query('insert into agent_skills (agent_id, skill_name) values ($1, $2) on conflict do nothing', [agentId, name]);
    await this.announceSkills();
  }

  private async announceSkills(): Promise<void> {
    this.hub.broadcast({ type: 'skills', skills: await this.skills() });
  }

  /** Projects with a repository and no checks (active or proposed) whose Project Manager hasn't been asked to propose any yet. */
  async projectsWithoutChecks(): Promise<Project[]> {
    const rows = await this.db.query(`${PROJECTS} where p.repo_url <> '' and p.checks_asked_at is null
      and not exists (select 1 from project_checks c where c.project_id = p.id and c.status in ('active', 'proposed')) order by p.created_at`);
    return rows.map(toProject);
  }

  async markChecksAsked(projectId: string): Promise<void> {
    await this.db.query('update projects set checks_asked_at = now() where id = $1', [projectId]);
  }

  // ---- people ----

  async userExists(id: string): Promise<boolean> {
    return (await this.db.query('select 1 from users where id = $1', [id])).length > 0;
  }

  /** The workspace owner: the one account. */
  async ownerId(): Promise<string | null> {
    const rows = await this.db.query<{ id: string }>(`select id from users where role = 'owner' order by created_at limit 1`);
    return rows[0]?.id ?? null;
  }

  /** A person's role (always owner), or null if there's no such account. */
  async userRole(id: string): Promise<string | null> {
    const rows = await this.db.query<{ role: string }>('select role from users where id = $1', [id]);
    return rows[0]?.role ?? null;
  }

  async userName(id: string): Promise<string> {
    const rows = await this.db.query<{ name: string }>('select name from users where id = $1', [id]);
    return rows[0]?.name ?? 'Someone';
  }

  // ---- settings ----

  async settings(): Promise<Settings> {
    const rows = await this.db.query<{ key: string; value: unknown }>('select key, value from settings');
    const s: Record<string, unknown> = { ...DEFAULT_SETTINGS };
    for (const r of rows) if (r.key in s) s[r.key] = r.value;
    return s as Settings;
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS) || value === undefined) continue;
      await this.db.query(
        'insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value',
        [key, JSON.stringify(value)],
      );
    }
    const settings = await this.settings();
    this.hub.broadcast({ type: 'settings', settings });
    return settings;
  }

  // ---- agents ----

  async agents(includeArchived = false): Promise<Agent[]> {
    const rows = await this.db.query(`select * from agents ${includeArchived ? '' : 'where not archived'} order by sort`);
    return rows.map(toAgent);
  }

  async getAgent(id: string): Promise<Agent | null> {
    const rows = await this.db.query('select * from agents where id = $1', [id]);
    return rows[0] ? toAgent(rows[0]) : null;
  }

  async lead(): Promise<Agent | null> {
    const rows = await this.db.query('select * from agents where is_lead and not archived order by sort limit 1');
    return rows[0] ? toAgent(rows[0]) : null;
  }

  async createAgent(input: {
    id: string; name: string; initials: string; role: string; model: string; instructions: string; canCode: boolean; reportsTo: string | null;
    isRemote?: boolean; projectId?: string | null; briefing?: string;
  }): Promise<Agent> {
    const [{ n }] = await this.db.query<{ n: number }>('select coalesce(max(sort), 0)::int + 1 as n from agents');
    const rows = await this.db.query(
      `insert into agents (id, name, initials, role, model, instructions, can_code, reports_to, sort, is_remote, project_id, briefing)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning *`,
      [input.id, input.name, input.initials, input.role, input.model, input.instructions, input.canCode, input.reportsTo, n,
        !!input.isRemote, input.projectId ?? null, input.briefing ?? ''],
    );
    const agent = toAgent(rows[0]);
    this.hub.broadcast({ type: 'agent', agent });
    if (!agent.isRemote && (await this.getChannel('general'))) {
      await this.db.query(`insert into channel_agents (channel_id, agent_id) values ('general', $1) on conflict do nothing`, [agent.id]);
      await this.announceChannel((await this.getChannel('general'))!);
    }
    return agent;
  }

  async updateAgent(
    id: string,
    patch: Partial<{ name: string; initials: string; role: string; model: string; instructions: string; canCode: boolean; reportsTo: string | null; paused: boolean; status: string; task: string | null; archived: boolean; maxTurns: number; briefing: string; tokenHash: string | null; plainEnglish: boolean; shellAccess: string; shellRequest: string; shellRequestScope: string | null; shellRequestBy: string | null }>,
  ): Promise<Agent | null> {
    const { sql, values } = setClause({
      name: patch.name, initials: patch.initials, role: patch.role, model: patch.model, instructions: patch.instructions,
      can_code: patch.canCode, reports_to: patch.reportsTo, paused: patch.paused, status: patch.status, task: patch.task,
      archived: patch.archived, max_turns: patch.maxTurns, briefing: patch.briefing, token_hash: patch.tokenHash, plain_english: patch.plainEnglish, shell_access: patch.shellAccess, shell_request: patch.shellRequest, shell_request_scope: patch.shellRequestScope, shell_request_by: patch.shellRequestBy,
    });
    if (!sql) return this.getAgent(id);
    const rows = await this.db.query(`update agents set ${sql} where id = $1 returning *`, [id, ...values]);
    if (!rows[0]) return null;
    const agent = toAgent(rows[0]);
    this.hub.broadcast({ type: 'agent', agent });
    return agent;
  }

  // ---- projects and channels ----

  async getProject(id: string): Promise<Project | null> {
    const rows = await this.db.query(`${PROJECTS} where id = $1`, [id]);
    return rows[0] ? toProject(rows[0]) : null;
  }

  async projectByKey(key: string): Promise<Project | null> {
    const rows = await this.db.query(`${PROJECTS} where key = $1`, [key.toUpperCase()]);
    return rows[0] ? toProject(rows[0]) : null;
  }

  async firstProject(): Promise<Project | null> {
    const rows = await this.db.query(`${PROJECTS} order by created_at limit 1`);
    return rows[0] ? toProject(rows[0]) : null;
  }

  async createProject(userId: string, input: { name: string; key: string; desc: string }): Promise<Project> {
    const id = input.key.toLowerCase();
    if (await this.getProject(id)) throw new HttpError(409, `The key ${input.key} is already used by another project.`);
    const rows = await this.db.query(
      'insert into projects (id, key, name, description, created_by) values ($1, $2, $3, $4, $5) returning *',
      [id, input.key, input.name, input.desc, userId],
    );
    const project = (await this.getProject(id))!;
    await this.announceProject(project);
    return project;
  }

  async updateProject(id: string, patch: Partial<{ repoUrl: string; defaultBranch: string; name: string; desc: string; verify: boolean; verifySteps: string; instructions: string; ownInstructions: boolean; agentRoles: Record<string, 'read' | 'none'>; skillsOff: string[] }>): Promise<Project | null> {
    const { sql, values } = setClause({ repo_url: patch.repoUrl, default_branch: patch.defaultBranch, name: patch.name, description: patch.desc, verify: patch.verify, verify_steps: patch.verifySteps,
      instructions: patch.instructions, own_instructions: patch.ownInstructions,
      agent_roles: patch.agentRoles && JSON.stringify(patch.agentRoles), skills_off: patch.skillsOff && JSON.stringify(patch.skillsOff) });
    if (!sql) return this.getProject(id);
    const rows = await this.db.query(`update projects set ${sql} where id = $1 returning id`, [id, ...values]);
    if (!rows[0]) return null;
    const project = (await this.getProject(id))!;
    await this.announceProject(project);
    return project;
  }

  async announceProject(project: Project): Promise<void> {
    this.hub.broadcast({ type: 'project', project });
  }

  async getChannel(id: string): Promise<Channel | null> {
    const rows = await this.db.query(`${CHANNELS} where c.id = $1`, [id]);
    return rows[0] ? toChannel(rows[0]) : null;
  }

  async announceChannel(channel: Channel): Promise<void> {
    this.hub.broadcast({ type: 'channel', channel });
  }

  async createChannel(userId: string, input: { name: string; desc: string }): Promise<Channel> {
    if (await this.getChannel(input.name)) throw new HttpError(409, `#${input.name} already exists.`);
    await this.db.query('insert into channels (id, name, description, created_by) values ($1, $1, $2, $3)', [input.name, input.desc, userId]);
    const channel = (await this.getChannel(input.name))!;
    await this.announceChannel(channel);
    return channel;
  }

  /** Replaces the set of agents in a channel. */
  async setChannelAgents(channelId: string, agentIds: string[]): Promise<Channel> {
    await this.db.query('delete from channel_agents where channel_id = $1', [channelId]);
    for (const id of [...new Set(agentIds)]) {
      await this.db.query('insert into channel_agents (channel_id, agent_id) values ($1, $2) on conflict do nothing', [channelId, id]);
    }
    const channel = (await this.getChannel(channelId))!;
    await this.announceChannel(channel);
    return channel;
  }

  async channelsOf(agentId: string): Promise<string[]> {
    return (await this.db.query<{ channel_id: string }>('select channel_id from channel_agents where agent_id = $1 order by channel_id', [agentId])).map((r) => r.channel_id);
  }

  // ---- audit log ----

  /** Records who did what. `actor` is a user id, an agent id, or "system". */
  async audit(actor: string, action: string, target = '', detail = ''): Promise<void> {
    await this.db.query('insert into audit_log (actor, action, target, detail) values ($1, $2, $3, $4)', [actor, action, target.slice(0, 200), detail.slice(0, 500)]);
  }

  async auditLog(limit = 200): Promise<AuditEntry[]> {
    const rows = await this.db.query('select * from audit_log order by id desc limit $1', [limit]);
    return rows.map((r: Row) => ({ id: r.id, at: ms(r.at), actor: r.actor, action: r.action, target: r.target, detail: r.detail }));
  }

  // ---- cards ----

  async getCard(id: string): Promise<Card | null> {
    const rows = await this.db.query('select * from cards where id = $1', [id]);
    return rows[0] ? toCard(rows[0]) : null;
  }

  /** Each project with the backlog its last check-in covered, and whether one happened in the last few minutes. */
  async checkInStates(cooldownMinutes: number): Promise<{ id: string; name: string; sig: string | null; recent: boolean; moved: boolean }[]> {
    // moved: an agent's run in the project (other than a check-in) ended since the last check-in, so the same
    // backlog is worth another look: work finished and nothing may have started after it.
    return (await this.db.query<{ id: string; name: string; checkin_sig: string | null; recent: boolean; moved: boolean }>(
      `select p.id, p.name, p.checkin_sig, coalesce(p.checkin_at > now() - ($1 || ' minutes')::interval, false) as recent,
        exists (select 1 from runs r where r.kind <> 'checkin' and r.ended_at > p.checkin_at
          and (r.scope = 'p:' || p.id or r.card_id in (select c.id from cards c where c.project_id = p.id))) as moved
       from projects p order by p.created_at`, [String(cooldownMinutes)],
    )).map((r) => ({ id: r.id, name: r.name, sig: r.checkin_sig, recent: !!r.recent, moved: !!r.moved }));
  }

  /** Projects whose last check-in (of either kind) is older than the given minutes, or that never had one. */
  async reportsDue(everyMinutes: number): Promise<{ id: string; name: string }[]> {
    return this.db.query<{ id: string; name: string }>(
      `select id, name from projects where report_at is null or report_at <= now() - ($1 || ' minutes')::interval order by created_at`, [String(everyMinutes)],
    );
  }

  /** True while the lead has a check-in waiting or running for the project. */
  async checkInPending(projectId: string): Promise<boolean> {
    return (await this.db.query(
      `select 1 from runs where kind = 'checkin' and scope = $1 and status in ('queued', 'running') limit 1`, ['p:' + projectId],
    )).length > 0;
  }

  /** Records a check-in (with its backlog), or forgets the last one when sig is null. */
  async setCheckIn(projectId: string, sig: string | null): Promise<void> {
    if (sig === null) await this.db.query('update projects set checkin_sig = null where id = $1', [projectId]);
    else await this.db.query('update projects set checkin_sig = $2, checkin_at = now(), report_at = now() where id = $1', [projectId, sig]);
  }

  /** Records a regular check-in, which also counts as the latest check-in for the stall cooldown. */
  async markReport(projectId: string): Promise<void> {
    await this.db.query('update projects set report_at = now(), checkin_at = now() where id = $1', [projectId]);
  }

  /** True while any agent has work waiting or running in the project. */
  /** Cards in a project that have a run queued or running. */
  async activeCardIds(projectId: string): Promise<Set<string>> {
    return new Set((await this.db.query<{ card_id: string }>(
      `select distinct card_id from runs where status in ('queued', 'running') and card_id in (select id from cards where project_id = $1)`, [projectId],
    )).map((r) => r.card_id));
  }

  async projectBusy(projectId: string): Promise<boolean> {
    return (await this.db.query(
      `select 1 from runs where status in ('queued', 'running') and (scope = $2 or card_id in (select id from cards where project_id = $1)) limit 1`,
      [projectId, 'p:' + projectId],
    )).length > 0;
  }

  async projectCards(projectId: string): Promise<Card[]> {
    return (await this.db.query('select * from cards where project_id = $1 order by created_at, id', [projectId])).map(toCard);
  }

  async createCard(input: { projectId: string; title: string; desc?: string; who: string | null; col: string; createdBy: string; tags?: string[] }): Promise<Card> {
    // Bumping the counter in one statement keeps card numbers unique under concurrent creates.
    const seq = await this.db.query<{ seq: number; key: string }>(
      'update projects set seq = seq + 1 where id = $1 returning seq, key',
      [input.projectId],
    );
    if (!seq[0]) throw new HttpError(404, "That project doesn't exist.");
    const id = `${seq[0].key}-${seq[0].seq - 1}`;
    const rows = await this.db.query(
      `insert into cards (id, project_id, title, description, col, who, tags, created_by)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) returning *`,
      [id, input.projectId, input.title, input.desc ?? '', input.col, input.who, JSON.stringify(input.tags ?? []), input.createdBy],
    );
    const card = toCard(rows[0]);
    await this.db.query('insert into card_moves (card_id, project_id, from_col, to_col) values ($1, $2, null, $3)', [card.id, card.p, card.col]);
    this.hub.broadcast({ type: 'card', card });
    return card;
  }

  async updateCard(
    id: string,
    patch: Partial<{ col: string; who: string | null; title: string; desc: string; approvedBy: string | null; branch: string | null; needsHuman: boolean; reviewNote: string; flagReason: string; builtBy: string | null; submittedSha: string | null; mergedSha: string | null; subtasks: Subtask[] }>,
  ): Promise<Card | null> {
    const { sql, values } = setClause({
      col: patch.col, who: patch.who, title: patch.title, description: patch.desc, approved_by: patch.approvedBy,
      branch: patch.branch, needs_human: patch.needsHuman, review_note: patch.reviewNote, flag_reason: patch.flagReason, built_by: patch.builtBy,
      submitted_sha: patch.submittedSha, merged_sha: patch.mergedSha,
      subtasks: patch.subtasks === undefined ? undefined : JSON.stringify(patch.subtasks),
    });
    if (!sql) return this.getCard(id);
    // The subquery reads the row as it was before this update: the column the card is leaving.
    let rows = await this.db.query(`update cards set ${sql}, updated_at = now() where id = $1 returning *, (select col from cards where id = $1) as old_col`, [id, ...values]);
    if (!rows[0]) return null;
    if (rows[0].old_col !== rows[0].col) {
      await this.db.query('insert into card_moves (card_id, project_id, from_col, to_col) values ($1, $2, $3, $4)', [id, rows[0].project_id, rows[0].old_col, rows[0].col]);
    }
    // A card that is reopened comes back out of the archive.
    if (rows[0].archived_at && rows[0].col !== 'done') rows = await this.db.query('update cards set archived_at = null where id = $1 returning *', [id]);
    const card = toCard(rows[0]);
    this.hub.broadcast({ type: 'card', card });
    return card;
  }

  /** Moves cards into or out of the archive. Only finished cards can be archived. Returns the cards that changed. */
  async setArchived(ids: string[], archived: boolean): Promise<Card[]> {
    if (!ids.length) return [];
    const rows = archived
      ? await this.db.query(`update cards set archived_at = now() where id = any($1::text[]) and col = 'done' and archived_at is null returning *`, [ids])
      : await this.db.query('update cards set archived_at = null where id = any($1::text[]) and archived_at is not null returning *', [ids]);
    const cards = rows.map(toCard);
    for (const card of cards) this.hub.broadcast({ type: 'card', card });
    return cards;
  }

  /** Finished cards still on the board: all of one project's, or everywhere those untouched for the given number of days. */
  async doneOnBoard(where: { projectId: string } | { olderThanDays: number }): Promise<string[]> {
    const rows = 'projectId' in where
      ? await this.db.query<{ id: string }>(`select id from cards where col = 'done' and archived_at is null and project_id = $1`, [where.projectId])
      : await this.db.query<{ id: string }>(`select id from cards where col = 'done' and archived_at is null and updated_at < now() - ($1 || ' days')::interval`, [String(where.olderThanDays)]);
    return rows.map((r) => r.id);
  }

  /** Deletes a message, and its replies when it starts a thread. Returns the ids removed. */
  async deleteMessage(id: number): Promise<{ scope: string; ids: number[] } | null> {
    const msg = await this.getMessage(id);
    if (!msg) return null;
    const ids = (await this.db.query<{ id: number }>('select id from messages where id = $1 or parent_id = $1', [id])).map((r) => r.id);
    await this.db.query('delete from notifications where root_id = any($1::int[])', [ids]);
    await this.db.query('delete from messages where id = $1', [id]);
    this.hub.broadcast({ type: 'messages-removed', ids });
    return { scope: msg.scope, ids };
  }

  /** Deletes a card for good: its thread, its runs and its notifications. Command history keeps the commands, unlinked. */
  async deleteCard(cardId: string): Promise<void> {
    const ids = (await this.db.query<{ id: number }>('select id from messages where scope = $1', ['card:' + cardId])).map((r) => r.id);
    await this.db.query('delete from notifications where card_id = $1', [cardId]);
    await this.db.query('delete from messages where scope = $1', ['card:' + cardId]);
    await this.db.query('delete from run_steps where run_id in (select id from runs where card_id = $1)', [cardId]);
    await this.db.query('delete from runs where card_id = $1', [cardId]);
    await this.db.query('delete from card_moves where card_id = $1', [cardId]);
    await this.db.query('update ssh_requests set card_id = null where card_id = $1', [cardId]);
    await this.db.query('delete from cards where id = $1', [cardId]);
    this.hub.broadcast({ type: 'card-removed', id: cardId, messages: ids });
  }

  // ---- messages ----

  async getMessage(id: number): Promise<Msg | null> {
    const rows = await this.db.query('select * from messages where id = $1', [id]);
    return rows[0] ? toMsg(rows[0]) : null;
  }

  /** The root message and its replies, or a card's whole thread. Oldest first. */
  async threadMessages(scope: string, parent: number | null, limit = 40): Promise<Msg[]> {
    const rows = parent
      ? await this.db.query('select * from (select * from messages where id = $1 or parent_id = $1 order by id desc limit $2) t order by id', [parent, limit])
      : await this.db.query('select * from (select * from messages where scope = $1 order by id desc limit $2) t order by id', [scope, limit]);
    return rows.map(toMsg);
  }

  /**
   * Scopes: "p:<project>" and "c:<channel>" hold threads (a root message plus replies);
   * "card:<id>" is one flat thread per card.
   */
  async postMessage(scope: string, parent: number | null, author: string, text: string, opts: { notify?: boolean } = {}): Promise<Msg> {
    const [kind, ...rest] = scope.split(':');
    const target = rest.join(':');
    const found =
      kind === 'p' ? await this.getProject(target)
      : kind === 'c' ? await this.getChannel(target)
      : kind === 'card' ? await this.getCard(target)
      : null;
    if (!found) throw new HttpError(404, "That conversation doesn't exist.");
    if (parent !== null) {
      const root = await this.getMessage(parent);
      if (kind === 'card' || !root || root.scope !== scope || root.parent !== null) {
        throw new HttpError(400, "That thread doesn't exist.");
      }
    }
    const rows = await this.db.query(
      'insert into messages (scope, parent_id, author, body) values ($1, $2, $3, $4) returning *',
      [scope, parent, author, text.slice(0, 8000)],
    );
    const message = toMsg(rows[0]);
    this.hub.broadcast({ type: 'message', message });
    // People mentioned by someone else get a notification.
    if (author !== 'system' && opts.notify !== false) {
      const mentioned = [...new Set([...message.text.matchAll(/@\{([^}\s]+)\}/g)].map((m) => m[1]))];
      for (const id of mentioned) {
        if (id !== author && (await this.userExists(id))) {
          await this.notify(id, 'mention', scope, message.parent ?? message.id, kind === 'card' ? target : null, author, message.text);
        }
      }
    }
    return message;
  }

  // ---- notifications ----

  /** Marks approval notifications read for everyone once the thing they asked about is decided. Matches on the end of the text. */
  async clearApprovals(tail: string): Promise<void> {
    const rows = await this.db.query<{ id: number; user_id: string }>(
      `update notifications set read_at = now() where kind = 'approval' and read_at is null and right(body, length($1)) = $1 returning id, user_id`, [tail],
    );
    const byUser = new Map<string, number[]>();
    for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r.id]);
    for (const [userId, ids] of byUser) this.hub.sendToUser(userId, { type: 'notifications-read', ids });
  }

  async notify(userId: string, kind: string, scope: string, root: number | null, cardId: string | null, author: string, text: string): Promise<void> {
    const rows = await this.db.query(
      'insert into notifications (user_id, kind, scope, root_id, card_id, author, body) values ($1, $2, $3, $4, $5, $6, $7) returning *',
      [userId, kind, scope, root, cardId, author, text.slice(0, 500)],
    );
    this.hub.sendToUser(userId, { type: 'notification', notification: toNote(rows[0]) });
  }

  /** Unread notifications, plus the most recent read ones. */
  async notificationsFor(userId: string): Promise<Notification[]> {
    const rows = await this.db.query(
      `select * from notifications where user_id = $1 and (read_at is null or created_at > now() - interval '7 days') order by id desc limit 60`,
      [userId],
    );
    return rows.map(toNote);
  }

  async markNotificationsRead(userId: string, ids: number[] | null): Promise<void> {
    if (ids === null) await this.db.query('update notifications set read_at = now() where user_id = $1 and read_at is null', [userId]);
    else for (const id of ids) await this.db.query('update notifications set read_at = now() where user_id = $1 and id = $2 and read_at is null', [userId, id]);
    this.hub.sendToUser(userId, { type: 'notifications-read', ids });
  }

  /** Where and by whom an agent's shell access was asked for. */
  async shellRequestOf(agentId: string): Promise<{ scope: string | null; by: string | null }> {
    const rows = await this.db.query<{ shell_request_scope: string | null; shell_request_by: string | null }>('select shell_request_scope, shell_request_by from agents where id = $1', [agentId]);
    return { scope: rows[0]?.shell_request_scope ?? null, by: rows[0]?.shell_request_by ?? null };
  }

  /** Who approves work and is told when something waits for approval: the owner. */
  async approverIds(): Promise<string[]> {
    const owner = await this.ownerId();
    return owner ? [owner] : [];
  }

  // ---- runs ----

  async createRun(input: { agentId: string; cardId: string | null; scope: string; parent: number | null; kind: string; task: string; requestedBy: string | null; origin: string | null; hops?: number }): Promise<Run> {
    const rows = await this.db.query(
      `insert into runs (agent_id, card_id, scope, parent_id, kind, task, requested_by, origin, hops) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
      [input.agentId, input.cardId, input.scope, input.parent, input.kind, input.task.slice(0, 8000), input.requestedBy, input.origin, input.hops ?? 0],
    );
    const run = toRun(rows[0]);
    this.hub.broadcast({ type: 'run', run });
    return run;
  }

  async getRun(id: number): Promise<Run | null> {
    const rows = await this.db.query('select * from runs where id = $1', [id]);
    return rows[0] ? toRun(rows[0]) : null;
  }

  async queuedRuns(): Promise<Run[]> {
    return (await this.db.query(`select * from runs where status = 'queued' order by id`)).map(toRun);
  }

  /** The newest Claude Code session this agent had on this card or thread, to resume. */
  async lastSession(agentId: string, cardId: string | null, scope: string, parent: number | null): Promise<string | null> {
    const rows = cardId
      ? await this.db.query<{ session_id: string }>(`select session_id from runs where agent_id = $1 and card_id = $2 and kind <> 'lookin' and session_id is not null order by id desc limit 1`, [agentId, cardId])
      : await this.db.query<{ session_id: string }>(
        `select session_id from runs where agent_id = $1 and card_id is null and kind <> 'lookin' and scope = $2 and parent_id is not distinct from $3 and session_id is not null order by id desc limit 1`,
        [agentId, scope, parent],
      );
    return rows[0]?.session_id ?? null;
  }

  async updateRun(
    id: number,
    patch: Partial<{ status: string; sessionId: string | null; model: string; turns: number; error: string | null; summary: string | null; task: string; started: boolean; ended: boolean }>,
  ): Promise<Run | null> {
    const { sql, values } = setClause({
      status: patch.status, session_id: patch.sessionId, model: patch.model, turns: patch.turns,
      error: patch.error, summary: patch.summary, task: patch.task,
    });
    const extra = [patch.started ? 'started_at = now()' : '', patch.ended ? 'ended_at = now()' : ''].filter(Boolean);
    const set = [sql, ...extra].filter(Boolean).join(', ');
    if (!set) return this.getRun(id);
    const rows = await this.db.query(`update runs set ${set} where id = $1 returning *`, [id, ...values]);
    if (!rows[0]) return null;
    const run = toRun(rows[0]);
    this.hub.broadcast({ type: 'run', run });
    return run;
  }

  // ---- what a run did, and what it used ----

  /** Saves one step of a run and shows it to the people watching. */
  async addRunStep(run: { id: number; scope: string }, seq: number, step: { kind: RunStep['kind']; tool?: string | null; text: string; ok?: boolean | null }): Promise<RunStep> {
    const rows = await this.db.query(
      'insert into run_steps (run_id, seq, kind, tool, body, ok) values ($1, $2, $3, $4, $5, $6) returning *',
      [run.id, seq, step.kind, step.tool ?? null, step.text, step.ok ?? null],
    );
    const saved = toStep(rows[0]);
    this.hub.broadcast({ type: 'run-step', step: saved });
    return saved;
  }

  /** Notes on the run how far it has come, so a run that has gone quiet can be told from one that is busy. */
  async touchRun(id: number, steps: number): Promise<void> {
    const rows = await this.db.query('update runs set last_step_at = now(), steps = $2 where id = $1 returning *', [id, steps]);
    if (!rows[0]) return;
    const run = toRun(rows[0]);
    this.hub.broadcast({ type: 'run', run });
  }

  async runSteps(runId: number, after = 0, limit = 2000): Promise<RunStep[]> {
    // The newest steps, oldest first.
    const rows = await this.db.query('select * from (select * from run_steps where run_id = $1 and id > $2 order by id desc limit $3) s order by id', [runId, after, limit]);
    return rows.map(toStep);
  }

  /** Steps are for watching work and looking back at recent runs: older ones are dropped. Returns how many. */
  async pruneSteps(olderThanDays: number): Promise<number> {
    const rows = await this.db.query<{ n: number }>(
      `with gone as (delete from run_steps where created_at < now() - make_interval(days => $1) returning 1) select count(*)::int as n from gone`,
      [olderThanDays],
    );
    return rows[0]?.n ?? 0;
  }

  /**
   * Where the Claude plan's limits stand, as Claude Code last reported them: one entry per limit (the 5-hour one,
   * the weekly ones). Kept beside the settings; it is a reading, not something anyone sets.
   */
  async limits(): Promise<Limit[]> {
    const rows = await this.db.query<{ value: Limit[] }>(`select value from settings where key = 'claudeLimits'`);
    return Array.isArray(rows[0]?.value) ? rows[0].value : [];
  }

  async noteLimit(limit: Limit): Promise<void> {
    const all = (await this.limits()).filter((l) => l.type !== limit.type);
    all.push(limit);
    await this.db.query(`insert into settings (key, value) values ('claudeLimits', $1::jsonb) on conflict (key) do update set value = excluded.value`, [JSON.stringify(all)]);
  }

  /** What Claude Code last reported for a session and model, to tell a resumed session's totals from one run's. */
  async lastUsageRaw(sessionId: string, model: string): Promise<Usage | null> {
    const rows = await this.db.query<{ raw: Usage | null }>('select raw from run_usage where session_id = $1 and model = $2 and raw is not null order by id desc limit 1', [sessionId, model]);
    return rows[0]?.raw ?? null;
  }

  async addUsage(run: Run, projectId: string | null, sessionId: string | null, usage: Usage, raw: Usage | null): Promise<void> {
    await this.db.query(
      `insert into run_usage (run_id, agent_id, project_id, card_id, session_id, model, input, output, cache_read, cache_write, requests, cost_usd, raw)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)`,
      [run.id, run.agentId, projectId, run.cardId, sessionId, usage.model, Math.round(usage.input), Math.round(usage.output), Math.round(usage.cacheRead), Math.round(usage.cacheWrite), Math.round(usage.requests), usage.cost, raw ? JSON.stringify(raw) : null],
    );
  }

  /**
   * How the agents did over the last days: tokens and requests by day, model, agent and project, how runs ended,
   * and how cards moved across the board. tzMinutes is the viewer's offset from UTC (as Date.getTimezoneOffset gives it),
   * so days start at their midnight.
   */
  async analytics(days: number, tzMinutes = 0) {
    const since = new Date(Date.now() - days * 86400_000);
    const day = (col: string) => `to_char((${col} at time zone 'UTC') - make_interval(mins => $2), 'YYYY-MM-DD')`;
    const sums = `coalesce(sum(input), 0)::float8 as input, coalesce(sum(output), 0)::float8 as output, coalesce(sum(cache_read), 0)::float8 as cache_read,
      coalesce(sum(cache_write), 0)::float8 as cache_write, coalesce(sum(requests), 0)::float8 as requests, coalesce(sum(cost_usd), 0)::float8 as cost`;
    const ended = `count(*) filter (where status = 'done')::int as done, count(*) filter (where status = 'failed')::int as failed, count(*) filter (where status = 'stopped')::int as stopped`;
    // A run's project: its card's, or the project it was asked in.
    const runProject = `coalesce((select c.project_id from cards c where c.id = r.card_id), case when r.scope like 'p:%' then substr(r.scope, 3) end)`;
    const finished = `r.status in ('done', 'failed', 'stopped') and r.ended_at >= $1`;
    const avgMs = `coalesce(avg(extract(epoch from (r.ended_at - r.started_at))) filter (where r.started_at is not null), 0)::float8 * 1000 as avg_ms`;
    const [usageDay, usageModel, usageAgent, usageProject, runsDay, runsAgent, runsProject, doneCards, flow, rework] = await Promise.all([
      this.db.query<Row>(`select ${day('created_at')} as day, ${sums} from run_usage where created_at >= $1 group by 1 order by 1`, [since, tzMinutes]),
      this.db.query<Row>(`select model, ${sums}, count(distinct run_id)::int as runs from run_usage where created_at >= $1 group by model order by sum(input + output + cache_read + cache_write) desc`, [since]),
      this.db.query<Row>(`select agent_id, ${sums} from run_usage where created_at >= $1 group by agent_id`, [since]),
      this.db.query<Row>(`select project_id, ${sums} from run_usage where created_at >= $1 group by project_id`, [since]),
      this.db.query<Row>(`select ${day('r.ended_at')} as day, ${ended} from runs r where ${finished} group by 1 order by 1`, [since, tzMinutes]),
      this.db.query<Row>(`select r.agent_id, count(*)::int as runs, ${ended}, ${avgMs} from runs r where ${finished} group by r.agent_id`, [since]),
      this.db.query<Row>(`select ${runProject} as project_id, count(*)::int as runs, ${ended} from runs r where ${finished} group by 1`, [since]),
      // Each card that reached Done in the period, once: who built it and how long it took from being created.
      this.db.query<Row>(
        `select c.id, c.project_id, coalesce(c.built_by, c.who) as who, extract(epoch from (d.at - c.created_at))::float8 * 1000 as ms
           from (select card_id, min(at) as at from card_moves where to_col = 'done' and at >= $1 group by card_id) d
           join cards c on c.id = d.card_id`, [since]),
      this.db.query<Row>(
        `select from_col as col, avg(extract(epoch from (at - prev_at)))::float8 * 1000 as avg_ms, count(*)::int as n
           from (select *, lag(at) over (partition by card_id order by id) as prev_at from card_moves) m
          where from_col is not null and prev_at is not null and at >= $1 group by from_col`, [since]),
      this.db.query<{ reviewed: number; rework: number }>(
        `select count(*) filter (where to_col = 'review')::int as reviewed,
                count(*) filter (where from_col in ('review', 'verify') and to_col = 'doing')::int as rework
           from card_moves where at >= $1`, [since]),
    ]);
    const tokens = (r: Row) => ({ input: r.input, output: r.output, cacheRead: r.cache_read, cacheWrite: r.cache_write, total: r.input + r.output + r.cache_read + r.cache_write, requests: r.requests, cost: r.cost });
    const none = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, requests: 0, cost: 0 };
    const add = (a: typeof none, b: typeof none) => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, total: a.total + b.total, requests: a.requests + b.requests, cost: a.cost + b.cost });
    const byKey = <T>(rows: Row[], key: string, value: (r: Row) => T) => new Map<string, T>(rows.map((r) => [String(r[key] ?? ''), value(r)]));
    const count = (r?: Row) => ({ runs: r?.runs ?? 0, done: r?.done ?? 0, failed: r?.failed ?? 0, stopped: r?.stopped ?? 0 });

    const dayKeys = [...new Set([...usageDay.map((r) => r.day as string), ...runsDay.map((r) => r.day as string)])].sort();
    const uDay = byKey(usageDay, 'day', tokens), rDay = byKey(runsDay, 'day', (r) => r);
    const uAgent = byKey(usageAgent, 'agent_id', tokens), rAgent = byKey(runsAgent, 'agent_id', (r) => r);
    const uProject = byKey(usageProject, 'project_id', tokens), rProject = byKey(runsProject, 'project_id', (r) => r);
    const doneBy = (key: 'who' | 'project_id') => { const m = new Map<string, number>(); for (const c of doneCards) m.set(String(c[key] ?? ''), (m.get(String(c[key] ?? '')) ?? 0) + 1); return m; };
    const doneAgent = doneBy('who'), doneProject = doneBy('project_id');
    const totalRuns = runsAgent.reduce((a, r) => ({ runs: a.runs + r.runs, done: a.done + r.done, failed: a.failed + r.failed, stopped: a.stopped + r.stopped, ms: a.ms + r.avg_ms * r.runs }), { runs: 0, done: 0, failed: 0, stopped: 0, ms: 0 });
    return {
      days, since: since.getTime(),
      totals: {
        ...[...uAgent.values()].reduce(add, none),
        runs: totalRuns.runs, done: totalRuns.done, failed: totalRuns.failed, stopped: totalRuns.stopped,
        avgRunMs: totalRuns.runs ? totalRuns.ms / totalRuns.runs : 0,
        cardsDone: doneCards.length,
        avgCardMs: doneCards.length ? doneCards.reduce((a, c) => a + Math.max(0, c.ms), 0) / doneCards.length : 0,
      },
      daily: dayKeys.map((d) => ({ day: d, ...(uDay.get(d) ?? none), done: rDay.get(d)?.done ?? 0, failed: rDay.get(d)?.failed ?? 0, stopped: rDay.get(d)?.stopped ?? 0 })),
      byModel: usageModel.map((r) => ({ model: r.model as string, ...tokens(r), runs: r.runs as number })),
      byAgent: [...new Set([...uAgent.keys(), ...rAgent.keys()])].map((id) => ({
        agentId: id, ...count(rAgent.get(id)), avgMs: rAgent.get(id)?.avg_ms ?? 0, ...(uAgent.get(id) ?? none), cardsDone: doneAgent.get(id) ?? 0,
      })).sort((a, b) => b.total - a.total || b.runs - a.runs),
      byProject: [...new Set([...uProject.keys(), ...rProject.keys()])].map((id) => ({
        projectId: id || null, ...count(rProject.get(id)), ...(uProject.get(id) ?? none), cardsDone: doneProject.get(id) ?? 0,
      })).sort((a, b) => b.total - a.total || b.runs - a.runs),
      flow: {
        columns: COLUMNS.filter((c) => c !== 'done').map((c) => { const r = flow.find((f) => f.col === c); return { col: c, avgMs: r?.avg_ms ?? 0, n: r?.n ?? 0 }; }),
        reviewed: rework[0]?.reviewed ?? 0, rework: rework[0]?.rework ?? 0,
      },
    };
  }

  /**
   * Runs that were in flight when the server stopped go back in the queue, and continue the session they had: a
   * restart pauses work instead of losing it. A run cut off more than MAX_RESTARTS times is not started again.
   * With `again` false (the setting is off) they fail, as they did before. `id`: only that run.
   * Remote agents' runs carry on by themselves.
   */
  async requeueInterrupted(again: boolean, id?: number): Promise<Run[]> {
    const rows = await this.db.query(
      `update runs set
         status = case when $1::boolean and restarts < ${MAX_RESTARTS} then 'queued' else 'failed' end,
         error = case when $1::boolean and restarts < ${MAX_RESTARTS} then null
                      when $1::boolean then 'Crewline restarted during this run ${MAX_RESTARTS + 1} times, so it was not started again.'
                      else 'Crewline restarted during this run.' end,
         ended_at = case when $1::boolean and restarts < ${MAX_RESTARTS} then null else now() end,
         restarts = restarts + 1
       where status = 'running' and agent_id not in (select id from agents where is_remote) and ($2::int is null or id = $2::int)
       returning *`,
      [again, id ?? null],
    );
    const runs = rows.map(toRun);
    for (const run of runs) this.hub.broadcast({ type: 'run', run });
    return runs;
  }

  /** The number of the last step a run recorded, so a run that continues after a restart numbers on from it. */
  async lastStepSeq(runId: number): Promise<number> {
    const rows = await this.db.query<{ n: number }>('select coalesce(max(seq), 0)::int as n from run_steps where run_id = $1', [runId]);
    return rows[0]?.n ?? 0;
  }

  // ---- remote agents ----

  async agentByTokenHash(hash: string): Promise<Agent | null> {
    const rows = await this.db.query('select * from agents where token_hash = $1 and not archived and is_remote', [hash]);
    return rows[0] ? toAgent(rows[0]) : null;
  }

  /** Records that a remote agent checked in. Broadcast at most once a minute, to keep the noise down. */
  async touchAgent(id: string): Promise<void> {
    const rows = await this.db.query(
      `update agents set last_seen = now() where id = $1 returning *, (select last_seen from agents where id = $1) as previous`,
      [id],
    );
    const previous = rows[0]?.previous ? ms(rows[0].previous) : 0;
    if (rows[0] && Date.now() - previous > 60_000) this.hub.broadcast({ type: 'agent', agent: toAgent(rows[0]) });
  }

  async runningRunFor(agentId: string): Promise<Run | null> {
    const rows = await this.db.query(`select * from runs where agent_id = $1 and status = 'running' order by id limit 1`, [agentId]);
    return rows[0] ? toRun(rows[0]) : null;
  }

  /** Atomically hands the oldest waiting run to the agent. */
  async claimRun(agentId: string): Promise<Run | null> {
    const rows = await this.db.query(
      `update runs set status = 'running', started_at = now(), model = 'remote'
       where id = (select id from runs where agent_id = $1 and status = 'queued' order by id limit 1) and status = 'queued'
       returning *`,
      [agentId],
    );
    if (!rows[0]) return null;
    const run = toRun(rows[0]);
    this.hub.broadcast({ type: 'run', run });
    return run;
  }

  async runningRemoteRuns(): Promise<Run[]> {
    const rows = await this.db.query(`select * from runs where status = 'running' and agent_id in (select id from agents where is_remote)`);
    return rows.map(toRun);
  }

  /** The last run this agent started, whatever became of it. */
  async lastStartedRun(agentId: string): Promise<Run | null> {
    const rows = await this.db.query('select * from runs where agent_id = $1 and started_at is not null order by started_at desc, id desc limit 1', [agentId]);
    return rows[0] ? toRun(rows[0]) : null;
  }
}
