import { TABLES } from '@crewline/protocol';

/**
 * Each entity is one table: an id, a version, and the row as JSON, with the columns we search on worked out from it.
 * Reading a table shows the state. Migrations only ever get added to.
 */
const INDEXED: Record<string, string[]> = {
  job: ['projectId', 'state'], task: ['projectId', 'jobId', 'phase'], attempt: ['taskId'], run: ['jobId', 'taskId', 'status', 'agentId'], candidate: ['taskId'],
  check_result: ['taskId', 'treeSha', 'checkId'], review: ['taskId', 'candidateId'], landing: ['projectId', 'taskId', 'status'], decision: ['jobId', 'taskId', 'status'], message: ['jobId'],
};
const entity = (t: string): string => `
  create table ${t} (
    id text primary key, version integer not null, doc text not null check (json_valid(doc))
    ${(INDEXED[t] ?? []).map((c) => `, ${c} text generated always as (json_extract(doc, '$.${c}')) virtual`).join('')}
  ) strict;
  ${(INDEXED[t] ?? []).map((c) => `create index ${t}_${c} on ${t}(${c});`).join('\n')}`;

export const MIGRATIONS: string[] = [
  `${TABLES.map(entity).join('\n')}
  create table event (
    seq integer primary key autoincrement, at text not null, type text not null, actor text not null, projectId text, jobId text, taskId text,
    text text not null, changes text not null
  ) strict;
  create index event_job on event(jobId, seq);
  create index event_project on event(projectId, seq);
  create table step (
    runId text not null, n integer not null, at text not null, kind text not null, tool text, name text, title text not null, body text,
    status text, exitCode integer, ms integer, primary key (runId, n)
  ) strict, without rowid;
  create table usage_day (
    day text not null, projectId text not null, jobId text not null, agentId text not null, engine text not null, model text not null,
    input integer not null default 0, cacheRead integer not null default 0, cacheWrite integer not null default 0, output integer not null default 0,
    costUsd real, runs integer not null default 0, primary key (day, jobId, agentId, engine, model)
  ) strict, without rowid;
  create table secret (id text primary key, sealed blob not null) strict;
  create table session (hash text primary key, memberId text not null, createdAt text not null, expiresAt text not null, lastSeenAt text not null) strict;
  create table login (memberId text primary key, email text not null unique, passwordHash text not null) strict;
  create table link (hash text primary key, kind text not null, doc text not null, expiresAt text not null, usedAt text) strict;
  create table effect (key text primary key, kind text not null, doc text not null, status text not null, result text, at text not null) strict;
  create virtual table search using fts5(kind unindexed, id unindexed, jobId unindexed, projectId unindexed, title, body, tokenize = 'unicode61 remove_diacritics 2');`,

  // What is open is looked at many times a minute, among thousands of rows that are not. The words have to match the query.
  `create index job_open on job(id) where state not in ('done', 'dropped');
  create index job_created on job(json_extract(doc, '$.createdAt'), id);
  create index task_open on task(projectId, id) where phase not in ('done', 'dropped');
  create index landing_open on landing(projectId, id) where status not in ('landed', 'ejected');
  create index run_open on run(id) where status != 'ended';
  create index run_attempt on run(json_extract(doc, '$.attemptId'), id);
  create index run_candidate on run(json_extract(doc, '$.candidateId'), id);
  create index run_kind on run(json_extract(doc, '$.projectId'), json_extract(doc, '$.kind'), id);
  create index decision_frozen on decision(json_extract(doc, '$.projectId'), id) where json_extract(doc, '$.kind') = 'frozen';
  create index effect_planned on effect(kind, at) where status = 'planned';
  -- Up to which event the log has been trimmed.
  create table trimmed (one integer primary key check (one = 1), seq integer not null) strict;
  insert into trimmed (one, seq) values (1, 0);`,
];
