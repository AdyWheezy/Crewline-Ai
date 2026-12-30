import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';

/** The small slice of a Postgres client the app needs. Both backends speak the same SQL. */
export interface Db {
  kind: 'postgres' | 'embedded';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function openDb(cfg: Config): Promise<Db> {
  if (cfg.databaseUrl || process.env.PGHOST) {
    const { default: pg } = await import('pg');
    // Connections stay open: opening one is slow, and by default they close after ten idle seconds, so
    // nearly every page load would wait for a new set. Compiling queries (jit) costs more than it saves at this size.
    const options = { max: 10, idleTimeoutMillis: 0, keepAlive: true, options: '-c jit=off' };
    const pool = new pg.Pool(cfg.databaseUrl ? { connectionString: cfg.databaseUrl, ...options } : options);
    pool.on('error', (err) => console.error('postgres pool error', err.message));
    // The database container can take a few seconds to accept connections.
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query('select 1');
        break;
      } catch (err) {
        if (attempt >= 30) throw err;
        await sleep(1000);
      }
    }
    // Opened now, so the first page load doesn't wait for them.
    const opened = await Promise.allSettled(Array.from({ length: options.max }, () => pool.connect()));
    for (const o of opened) if (o.status === 'fulfilled') o.value.release();
    return {
      kind: 'postgres',
      query: async (sql, params) => (await pool.query(sql, params as unknown[])).rows,
      exec: async (sql) => {
        await pool.query(sql);
      },
      close: () => pool.end(),
    };
  }

  // No Postgres configured: run an embedded Postgres (PGlite) from a local folder.
  // Good for development and trying things out; use real Postgres for a team.
  const { PGlite } = await import('@electric-sql/pglite');
  let lite;
  if (cfg.dataDir === ':memory:') {
    lite = new PGlite();
  } else {
    const dir = path.resolve(cfg.dataDir, 'pgdata');
    mkdirSync(dir, { recursive: true });
    lite = new PGlite(dir);
  }
  await lite.waitReady;
  return {
    kind: 'embedded',
    query: async (sql, params) => (await lite.query(sql, params as unknown[])).rows as never,
    exec: async (sql) => {
      await lite.exec(sql);
    },
    close: () => lite.close(),
  };
}

/** Ordered schema changes. Append new entries; never edit one that has shipped. */
const MIGRATIONS: string[] = [
  `
  create table users (
    id text primary key,
    email text not null unique,
    name text not null,
    password_hash text not null,
    role text not null default 'member',
    color text not null,
    created_at timestamptz not null default now()
  );
  create table sessions (
    token_hash text primary key,
    user_id text not null references users(id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
  );
  create table invites (
    code text primary key,
    created_by text not null references users(id) on delete cascade,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_by text references users(id) on delete set null,
    used_at timestamptz
  );
  create table agents (
    id text primary key,
    name text not null,
    initials text not null,
    role text not null,
    model text not null,
    status text not null default 'idle',
    task text,
    paused boolean not null default false,
    spent double precision not null default 0,
    budget double precision not null default 25,
    perms jsonb not null default '[]',
    gated jsonb not null default '[]',
    sort integer not null default 0
  );
  create table projects (
    id text primary key,
    key text not null unique,
    name text not null,
    description text not null default '',
    seq integer not null default 1,
    created_by text,
    created_at timestamptz not null default now()
  );
  create table channels (
    id text primary key,
    name text not null,
    description text not null default '',
    created_by text,
    created_at timestamptz not null default now()
  );
  create table cards (
    id text primary key,
    project_id text not null references projects(id) on delete cascade,
    title text not null,
    description text not null default '',
    col text not null default 'backlog',
    who text,
    tags jsonb not null default '[]',
    approved_by text,
    created_by text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table messages (
    id integer generated always as identity primary key,
    scope text not null,
    parent_id integer references messages(id) on delete cascade,
    author text not null,
    body text not null,
    created_at timestamptz not null default now()
  );
  create index messages_scope_idx on messages (scope, id);
  create index cards_project_idx on cards (project_id);
  `,
  // 2: real agents - a lead that others report to, code workspaces, a run queue, settings.
  `
  alter table agents add column instructions text not null default '';
  alter table agents add column reports_to text;
  alter table agents add column is_lead boolean not null default false;
  alter table agents add column can_code boolean not null default false;
  alter table agents add column max_turns integer not null default 60;
  alter table agents add column archived boolean not null default false;
  alter table projects add column repo_url text not null default '';
  alter table projects add column default_branch text not null default 'main';
  alter table cards add column branch text;
  alter table cards add column needs_human boolean not null default false;
  alter table cards add column review_note text not null default '';
  alter table cards add column flag_reason text not null default '';
  create table settings (key text primary key, value jsonb not null);
  create table runs (
    id integer generated always as identity primary key,
    agent_id text not null,
    card_id text,
    scope text not null,
    parent_id integer,
    kind text not null,
    task text not null,
    status text not null default 'queued',
    session_id text,
    model text,
    requested_by text,
    turns integer,
    error text,
    summary text,
    created_at timestamptz not null default now(),
    started_at timestamptz,
    ended_at timestamptz
  );
  create index runs_status_idx on runs (status, id);
  create index runs_card_idx on runs (card_id, id);
  `,
  // 3: tokens entered in the app, encrypted with a key kept outside the database.
  `
  create table secrets (
    name text primary key,
    value text not null,
    hint text not null default '',
    updated_at timestamptz not null default now()
  );
  `,
  // 4: remote agents, which connect from other machines over MCP.
  `
  alter table agents add column is_remote boolean not null default false;
  alter table agents add column project_id text;
  alter table agents add column briefing text not null default '';
  alter table agents add column token_hash text;
  alter table agents add column last_seen timestamptz;
  create unique index agents_token_idx on agents (token_hash) where token_hash is not null;
  `,
  // 5: roles (owner, admin, member, viewer), removing people, managed invites, password reset links.
  `
  update users set role = 'owner' where id = (select id from users where role = 'admin' order by created_at limit 1);
  alter table users add column disabled_at timestamptz;
  alter table invites add column id integer generated always as identity;
  alter table invites add column role text not null default 'member';
  alter table invites add column label text not null default '';
  alter table invites add column revoked_at timestamptz;
  update invites set code = encode(sha256(convert_to(code, 'UTF8')), 'hex');
  create table password_resets (
    token_hash text primary key,
    user_id text not null references users(id) on delete cascade,
    created_by text,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at timestamptz
  );
  `,
  // 6: who a run is ultimately for, agent-to-agent hops, agents in channels, an audit log,
  //    and a number per agent (its own system user in the sandbox).
  `
  alter table agents add column num integer generated always as identity;
  alter table runs add column origin text;
  alter table runs add column hops integer not null default 0;
  update runs set origin = requested_by where left(requested_by, 2) = 'u_';
  create table channel_agents (
    channel_id text not null references channels(id) on delete cascade,
    agent_id text not null,
    primary key (channel_id, agent_id)
  );
  insert into channel_agents (channel_id, agent_id)
    select c.id, a.id from channels c cross join agents a where not a.archived and not a.is_remote;
  create table audit_log (
    id integer generated always as identity primary key,
    at timestamptz not null default now(),
    actor text not null,
    action text not null,
    target text not null default '',
    detail text not null default ''
  );
  `,
  // 7: notifications for people: mentions, and work waiting for their approval.
  `
  create table notifications (
    id integer generated always as identity primary key,
    user_id text not null references users(id) on delete cascade,
    kind text not null,
    scope text not null,
    root_id integer,
    card_id text,
    author text not null,
    body text not null,
    created_at timestamptz not null default now(),
    read_at timestamptz
  );
  create index notifications_user_idx on notifications (user_id, id desc);
  `,
  // 8: Dev-Ops: machines reachable over SSH, and the commands an agent asks to run on them.
  `
  alter table agents add column is_ops boolean not null default false;
  create table machines (
    id integer generated always as identity primary key,
    name text not null unique,
    host text not null,
    port integer not null default 22,
    username text not null,
    public_key text not null,
    host_key text,
    pending_host_key text,
    created_by text,
    created_at timestamptz not null default now()
  );
  create table ssh_requests (
    id integer generated always as identity primary key,
    agent_id text not null,
    machine_id integer references machines(id) on delete set null,
    machine_name text not null,
    command text not null,
    reason text not null default '',
    scope text not null,
    parent_id integer,
    card_id text,
    origin text,
    status text not null default 'pending',
    decided_by text,
    decided_at timestamptz,
    note text not null default '',
    exit_code integer,
    output text,
    created_at timestamptz not null default now(),
    finished_at timestamptz
  );
  `,
  // 9: people in channels, and private channels that only their members (and owners and admins) see.
  `
  alter table channels add column is_private boolean not null default false;
  create table channel_people (
    channel_id text not null references channels(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    primary key (channel_id, user_id)
  );
  `,
  // 10: people who may approve work in one project, on top of owners and admins.
  `
  create table project_approvers (
    project_id text not null references projects(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    primary key (project_id, user_id)
  );
  `,
  // 11: remembers the backlog the Project Manager last checked in on, and when, for each project.
  `
  alter table projects add column checkin_sig text;
  alter table projects add column checkin_at timestamptz;
  `,
  // 12: finished cards can be moved off the board into the project's archive.
  `
  alter table cards add column archived_at timestamptz;
  `,
  // 13: an agent can be asked to write its replies in plain English. On for the lead to start with.
  `
  alter table agents add column plain_english boolean not null default false;
  update agents set plain_english = true where is_lead;
  `,
  // 14: full shell access inside an agent's sandbox, and the lead's request for it waiting on an owner or admin.
  `
  alter table agents add column shell_access text not null default 'standard';
  alter table agents add column shell_request text not null default '';
  alter table agents add column shell_request_scope text;
  alter table agents add column shell_request_by text;
  `,
  // 15: Dev-Ops runs routine commands straight away; installs and new connections still wait. Each command records which.
  `
  alter table ssh_requests add column auto boolean not null default false;
  alter table ssh_requests add column guard text not null default '';
  update agents set instructions = replace(replace(replace(instructions,
    'Every command needs an admin''s approval, so make each one count: say exactly what it does and why.',
    'Routine commands run straight away and you get the output back. Installing anything new, connecting anywhere new, and pushing or merging code wait for an owner or admin to approve. Say exactly what each command does and why.'),
    '3. When a command waits for approval, stop. You are woken with the output once an admin approves, or with their reason if they deny it. Never try to get around the approval rules.',
    '3. When a command waits for approval, stop. You are woken with the output once an admin approves, or with their reason if they deny it. Never try to get around the approval rules.'),
    'You run commands on the workspace''s machines over SSH, for the owners and admins.',
    'You run commands on the workspace''s machines over SSH, for the owners and admins. Everything you run is logged with its output.')
  where is_ops;
  `,
  // 16: a Verify step after merging, run by Dev-Ops on staging
  `
  alter table projects add column verify boolean not null default false;
  alter table projects add column verify_steps text not null default '';
  alter table cards add column built_by text;
  `,
  // 17: Dev-Ops can copy a project's code to a machine over SSH (no GitHub credentials on the machine)
  `
  alter table ssh_requests add column sync text;
  update agents set instructions = replace(instructions,
    '1. Use list_machines to see which machines exist. You never see or handle SSH keys: Crewline connects for you.',
    '1. Use list_machines to see which machines exist. You never see or handle SSH keys: Crewline connects for you. To get a project''s code onto a machine, use sync_repo: Crewline copies it over SSH, so machines need no GitHub access and you never need a GitHub token.')
  where is_ops;
  `,
  // 18: approval reminders for SSH requests that are no longer waiting are marked read
  `
  update notifications set read_at = now() where kind = 'approval' and read_at is null
    and not exists (select 1 from ssh_requests r where r.status = 'pending'
      and right(notifications.body, length('asks to run a command on ' || r.machine_name || ': ' || left(r.command, 200))) = 'asks to run a command on ' || r.machine_name || ': ' || left(r.command, 200));
  `,
  // 19: Dev-Ops can give a long command (a full test suite) more than 5 minutes
  `
  alter table ssh_requests add column timeout_minutes integer not null default 5;
  update agents set instructions = replace(instructions,
    '4. Prefer to look before you change: check status, versions and disk space before updating or restarting anything.',
    '4. Prefer to look before you change: check status, versions and disk space before updating or restarting anything. Commands stop after 5 minutes unless you pass timeout_minutes (up to 20): set it for long jobs such as a full test suite, instead of polling with sleep loops.')
  where is_ops;
  `,
  // 20: projects open to everyone, or only to the people chosen (plus owners and admins).
  `
  alter table projects add column is_private boolean not null default false;
  create table project_people (
    project_id text not null references projects(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    primary key (project_id, user_id)
  );
  `,
  // 21: named checks: fixed commands agents run to test work (tests, builds, browser checks). Agents propose,
  // owners and admins approve. checks_asked_at: when the Project Manager was asked to propose a project's first checks.
  `
  create table project_checks (
    id integer generated always as identity primary key,
    project_id text not null references projects(id) on delete cascade,
    name text not null,
    command text not null,
    description text not null default '',
    timeout_minutes integer not null default 10,
    status text not null default 'active',
    proposed_by text,
    decided_by text,
    reason text not null default '',
    created_at timestamptz not null default now(),
    decided_at timestamptz
  );
  create unique index project_checks_active on project_checks (project_id, name) where status = 'active';
  alter table projects add column checks_asked_at timestamptz;
  `,
  // 22: report_at: when the Project Manager last checked in on a project, for regular check-ins.
  `
  alter table projects add column report_at timestamptz;
  `,
  // 23: skills: Claude Code skills an owner or admin installed from a repository, pinned to a commit, and which agents use each.
  `
  create table skills (
    name text primary key,
    description text not null default '',
    source_url text not null,
    path text not null default '',
    commit_sha text not null,
    files integer not null default 0,
    bytes integer not null default 0,
    license text not null default '',
    dir text not null,
    note text not null default '',
    installed_by text,
    installed_at timestamptz not null default now()
  );
  create table agent_skills (
    agent_id text not null references agents(id) on delete cascade,
    skill_name text not null references skills(name) on delete cascade,
    primary key (agent_id, skill_name)
  );
  `,
  // 24: Crewline is for one person, the owner. Invites, other accounts' access, private projects and
  // channels, and per-project approvers are gone.
  `
  drop table if exists invites;
  drop table if exists project_approvers;
  drop table if exists project_people;
  drop table if exists channel_people;
  alter table projects drop column if exists is_private;
  alter table channels drop column if exists is_private;
  alter table users drop column if exists disabled_at;
  alter table users alter column role set default 'owner';
  delete from settings where key = 'teammatesCanUseAgents';
  `,
  // 25: the accounts 24 left behind. Anyone who isn't an owner goes, with their sessions and sign-in links.
  // submitted_sha: the commit a card's branch was at when it was submitted. Only that commit can be merged.
  `
  delete from users where role <> 'owner';
  alter table cards add column if not exists submitted_sha text;
  `,
  // 26: merged_sha: the merge commit a card landed in its project's branch as. Reverting it undoes the card.
  `
  alter table cards add column if not exists merged_sha text;
  `,
  // 27: what agents do, as it happens, and what it uses.
  //   run_steps: each step of a run (what the agent said, each tool call and its result), for the live Agents view.
  //   run_usage: tokens and requests per run and model. raw is the usage as Claude Code reported it for the session.
  //   card_moves: every change of column, for how long cards wait and how often they come back from review.
  //   cards.subtasks: the checklist the agent working a card keeps, shown as progress on the board.
  `
  create table run_steps (
    id bigint generated always as identity primary key,
    run_id integer not null,
    seq integer not null,
    kind text not null,
    tool text,
    body text not null default '',
    ok boolean,
    created_at timestamptz not null default now()
  );
  create index run_steps_run_idx on run_steps (run_id, id);
  alter table runs add column last_step_at timestamptz;
  alter table runs add column steps integer not null default 0;
  create table run_usage (
    id integer generated always as identity primary key,
    run_id integer not null,
    agent_id text not null,
    project_id text,
    card_id text,
    session_id text,
    model text not null,
    input bigint not null default 0,
    output bigint not null default 0,
    cache_read bigint not null default 0,
    cache_write bigint not null default 0,
    requests integer not null default 0,
    cost_usd double precision not null default 0,
    raw jsonb,
    created_at timestamptz not null default now()
  );
  create index run_usage_at_idx on run_usage (created_at);
  create index run_usage_session_idx on run_usage (session_id, id);
  create table card_moves (
    id integer generated always as identity primary key,
    card_id text not null,
    project_id text not null,
    from_col text,
    to_col text not null,
    at timestamptz not null default now()
  );
  create index card_moves_card_idx on card_moves (card_id, id);
  create index card_moves_at_idx on card_moves (at);
  insert into card_moves (card_id, project_id, from_col, to_col, at) select id, project_id, null, 'backlog', created_at from cards;
  insert into card_moves (card_id, project_id, from_col, to_col, at) select id, project_id, 'backlog', col, updated_at from cards where col <> 'backlog';
  alter table cards add column subtasks jsonb not null default '[]';
  `,
  // 28: work that carries on, and rules that are set once.
  //   runs.restarts: how many times a run was cut off by a restart and put back in the queue.
  //   projects.instructions: rules for every agent working in the project (own_instructions: in place of the workspace's).
  //   projects.agent_roles: agents limited in the project, { agent id: 'read' | 'none' }. Anyone not listed works there.
  //   projects.skills_off: skills no agent uses in the project.
  //   skills.everyone: every agent uses the skill, without turning it on for each.
  `
  alter table runs add column restarts integer not null default 0;
  alter table projects add column instructions text not null default '';
  alter table projects add column own_instructions boolean not null default false;
  alter table projects add column agent_roles jsonb not null default '{}';
  alter table projects add column skills_off jsonb not null default '[]';
  alter table skills add column everyone boolean not null default false;
  `,
  // Agents and settings on Opus 5.5 or Sonnet 5.5 move to 5.6: the same price, and newer.
  // Any other model someone chose stays.
  `
  update agents set model = 'claude-opus-5-6' where model = 'claude-opus-5-5';
  update agents set model = 'claude-sonnet-5-6' where model = 'claude-sonnet-5-5';
  update settings set value = '"claude-opus-5-6"' where key in ('defaultModel', 'fallbackModel') and value = '"claude-opus-5-5"';
  update settings set value = '"claude-sonnet-5-6"' where key in ('defaultModel', 'fallbackModel') and value = '"claude-sonnet-5-5"';
  `,
];

export async function migrate(db: Db): Promise<void> {
  await db.exec('create table if not exists schema_version (version integer not null)');
  const rows = await db.query<{ version: number }>('select version from schema_version');
  let version = rows[0]?.version ?? 0;
  if (!rows.length) await db.query('insert into schema_version (version) values (0)');
  while (version < MIGRATIONS.length) {
    await db.exec(`begin; ${MIGRATIONS[version]}; update schema_version set version = ${version + 1}; commit;`);
    version++;
  }
}

type AgentSeed = {
  id: string; name: string; initials: string; role: string; model: string;
  isLead: boolean; canCode: boolean; instructions: string;
};

export const LEAD_ID = 'pm';

const LEAD_INSTRUCTIONS = `You are the Project Manager, the lead of this AI team. Every other agent reports to you. You do not write code yourself.

When the owner asks for something:
1. Read the board (read_board). If the project has a repository, look at the code with Read, Glob and Grep until you understand what's involved.
2. Break the request into cards small enough for one agent to finish in one sitting. Create them with create_card; give each a description with clear acceptance criteria.
3. Start each card with assign_and_start, choosing the best-suited agent and giving concrete instructions. Give an agent one card at a time.
4. Reply to the owner with a short plan: the cards and who has each one.

When an agent submits a card for review, read its summary and the diff (view_diff), then do exactly one of:
- approve_card: the change is small, low-risk and does what the card asks.
- request_changes: it falls short. Give specific, actionable feedback.
- flag_for_human: it needs the owner's approval. Always flag changes to security, authentication, permissions, secrets, payments, data migrations or deletions, deployment or infrastructure config, dependencies, or public APIs, and anything over about 300 changed lines. When in doubt, flag it.

Keep the owner informed with brief updates. Don't narrate every step.`;

const WORKER = (focus: string) => `You are part of an AI team led by the Project Manager, who assigns you cards and reviews your work. ${focus}`;

const TEAM: AgentSeed[] = [
  { id: LEAD_ID, name: 'Project Manager', initials: 'PM', role: 'Lead agent', model: 'claude-opus-5-6', isLead: true, canCode: false, instructions: LEAD_INSTRUCTIONS },
  { id: 'atlas', name: 'Atlas', initials: 'AT', role: 'Backend agent', model: 'claude-opus-5-6', isLead: false, canCode: true,
    instructions: WORKER('You focus on server code, APIs, databases and infrastructure. Favor small, well-tested changes.') },
  { id: 'pixel', name: 'Pixel', initials: 'PX', role: 'Frontend agent', model: 'claude-sonnet-5-6', isLead: false, canCode: true,
    instructions: WORKER('You focus on user interfaces: markup, styles and client code. Keep the existing design language and check your work at phone and desktop widths where you can.') },
  { id: 'scout', name: 'Scout', initials: 'SC', role: 'QA agent', model: 'claude-sonnet-5-6', isLead: false, canCode: true,
    instructions: WORKER('You focus on testing: writing and fixing automated tests, reproducing bugs and checking that changes do what they claim.') },
  { id: 'quill', name: 'Quill', initials: 'QL', role: 'Docs agent', model: 'claude-sonnet-5-6', isLead: false, canCode: true,
    instructions: WORKER('You focus on documentation: READMEs, guides, code comments and changelogs. Write plainly and keep docs in step with the code.') },
];

const OPS_INSTRUCTIONS = `You are the Dev-Ops agent. You run commands on the workspace's machines over SSH, for the owner. Everything you run is logged with its output. You do not report to the Project Manager.

How you work:
1. Use list_machines to see which machines exist. You never see or handle SSH keys: Crewline connects for you. To get a project's code onto a machine, use sync_repo: Crewline copies it over SSH, so machines need no GitHub access and you never need a GitHub token.
2. To run something, call request_ssh_command with one machine, one command and a plain-language reason. Routine commands run straight away and you get the output back. Installing anything new, connecting anywhere new, and pushing or merging code wait for the owner to approve. Say exactly what each command does and why.
3. After asking, stop. You are woken with the output once the owner approves, or with their reason if they deny it.
4. Prefer to look before you change: check status, versions and disk space before updating or restarting anything. Commands stop after 5 minutes unless you pass timeout_minutes (up to 20): set it for long jobs such as a full test suite, instead of polling with sleep loops.
5. Never ask for a destructive command (deleting data, force-pushing, wiping, rebooting) unless the person asked for exactly that, and say so plainly in the reason.
6. If a request is denied, do not try to reach the same result another way. Report back and ask.
7. When the job is done, post a short summary: what ran, on which machine, and the result.`;

/** The choices for regular Project Manager check-ins, in minutes. 0: only when work stalls. */
export const CHECKIN_EVERY = [0, 30, 60, 120, 240, 480, 1440];

export const DEFAULT_SETTINGS = {
  maxConcurrent: 3,
  requireHumanForAll: false,
  backlogCheckIns: true,
  /** How often the Project Manager checks in on each project with open work, in minutes. 0: only when work stalls. */
  checkInEveryMinutes: 0,
  opsAutoRun: true,
  archiveDoneAfterDays: 7,
  runTimeoutMinutes: 30,
  defaultModel: 'claude-sonnet-5-6',
  /** A run cut off by a restart goes back in the queue and continues, instead of failing. */
  resumeAfterRestart: true,
  /** The model a run carries on with when its own reaches a usage limit. Empty: the run stops there. */
  fallbackModel: '',
  /** Rules every agent follows, in every project that doesn't replace them with its own. */
  teamInstructions: '',
};

/** First-run defaults and upgrades: the team, a #general channel, settings. Safe to run on every start. */
export async function seed(db: Db): Promise<void> {
  for (const [i, a] of TEAM.entries()) {
    const existing = await db.query<{ id: string; instructions: string }>('select id, instructions from agents where id = $1', [a.id]);
    if (!existing.length) {
      await db.query(
        `insert into agents (id, name, initials, role, model, instructions, is_lead, can_code, reports_to, sort, plain_english)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $7)`,
        [a.id, a.name, a.initials, a.role, a.model, a.instructions, a.isLead, a.canCode, a.isLead ? null : LEAD_ID, a.isLead ? -1 : i],
      );
    } else if (!existing[0].instructions) {
      // Upgrading from the scripted agents: give them real instructions and a lead.
      await db.query(
        'update agents set instructions = $2, can_code = $3, is_lead = $4, reports_to = $5, model = $6 where id = $1',
        [a.id, a.instructions, a.canCode, a.isLead, a.isLead ? null : LEAD_ID, a.model],
      );
    }
  }
  // The Dev-Ops agent answers to the owner, not to the lead. Created once; removing it sticks.
  if (!(await db.query('select 1 from agents where is_ops')).length) {
    await db.query(
      `insert into agents (id, name, initials, role, model, instructions, is_ops, can_code, reports_to, sort)
       values ('devops', 'Dev-Ops', 'DO', 'Dev-Ops agent', 'claude-opus-5-6', $1, true, false, null, 100)
       on conflict (id) do nothing`,
      [OPS_INSTRUCTIONS],
    );
  }
  await db.query(`update agents set status = 'idle', task = null where status <> 'idle'`);
  const [{ n: channelCount }] = await db.query<{ n: number }>('select count(*)::int as n from channels');
  if (!channelCount) {
    await db.query(`insert into channels (id, name, description) values ('general', 'general', 'Announcements and chatter with your agents.')`);
  }
  await db.query(
    `insert into channel_agents (channel_id, agent_id)
       select 'general', a.id from agents a
        where not a.archived and not a.is_remote and exists (select 1 from channels where id = 'general')
          and not exists (select 1 from channel_agents)`,
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await db.query('insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do nothing', [key, JSON.stringify(value)]);
  }
}
