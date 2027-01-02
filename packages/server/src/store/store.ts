import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { TABLES, emptyState, newId, type Change, type LogEvent, type Row, type State, type Step, type TableName, type Tables } from '@crewline/protocol';
import { MIGRATIONS } from './schema.ts';

/** Somebody else changed the row first. Load it again and decide again. */
export class Conflict extends Error { constructor(what: string) { super(`${what} changed while you were looking at it.`); this.name = 'Conflict'; } }
export class Missing extends Error { constructor(what: string) { super(`${what} no longer exists.`); this.name = 'Missing'; } }

export type Actor = LogEvent['actor'];
export const SYSTEM: Actor = { kind: 'system', id: 'system', name: 'Crewline' };
export interface What { type: string; text: string; actor?: Actor; projectId?: string | null; jobId?: string | null; taskId?: string | null }
export type Draft<K extends TableName> = Omit<Tables[K], keyof Row> & { id?: string };

/** Changes made inside `commit`. They land together with the event, or not at all. */
export interface Writer {
  add<K extends TableName>(table: K, row: Draft<K>): Tables[K];
  /** Merges a patch over the stored row. Give the row you read, so a stale one is refused. */
  set<K extends TableName>(table: K, row: Tables[K], patch: Partial<Omit<Tables[K], keyof Row>>): Tables[K];
  remove(table: TableName, id: string): void;
}

export class Store {
  readonly db: DatabaseSync;
  #statements = new Map<string, StatementSync>();
  #listeners = new Set<(event: LogEvent) => void>();
  #pending: LogEvent[] = [];
  #depth = 0;
  readonly now: () => Date;

  constructor(file: string, now: () => Date = () => new Date()) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.now = now;
    this.db = new DatabaseSync(file, { timeout: 5000 });
    this.db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma synchronous = full;');
    this.#migrate();
  }

  #migrate(): void {
    const { user_version: at } = this.db.prepare('pragma user_version').get() as { user_version: number };
    if (at > MIGRATIONS.length) throw new Error('This data was written by a newer version of Crewline. Update Crewline to open it.');
    for (let v = at; v < MIGRATIONS.length; v++) this.db.exec(`begin immediate; ${MIGRATIONS[v]}; pragma user_version = ${v + 1}; commit;`);
  }

  // ---- plain SQL, with the two mistakes node:sqlite lets through made impossible

  #prepare(sql: string, args: readonly SQLInputValue[]): StatementSync {
    const wanted = sql.match(/\?/g)?.length ?? 0;
    if (wanted !== args.length) throw new Error(`The query wants ${wanted} values and got ${args.length}: ${sql}`);
    if (args.some((a) => a === undefined)) throw new Error(`A value is undefined: ${sql}`);
    let s = this.#statements.get(sql);
    if (!s) this.#statements.set(sql, (s = this.db.prepare(sql)));
    return s;
  }
  all<T = Record<string, unknown>>(sql: string, ...args: SQLInputValue[]): T[] { return this.#prepare(sql, args).all(...args) as T[]; }
  one<T = Record<string, unknown>>(sql: string, ...args: SQLInputValue[]): T | null { return (this.#prepare(sql, args).get(...args) as T | undefined) ?? null; }
  run(sql: string, ...args: SQLInputValue[]): number { return Number(this.#prepare(sql, args).run(...args).changes); }

  /** Everything in `fn` lands together. `fn` must not await: nothing else may slip in between. */
  tx<T>(fn: () => T): T {
    if (this.#depth) return fn();
    this.db.exec('begin immediate');
    this.#depth = 1;
    let out: T;
    try {
      out = fn();
      if (out instanceof Promise) throw new Error('A transaction must not be async.');
      this.db.exec('commit');
    } catch (err) {
      this.#pending = [];
      this.db.exec('rollback');
      throw err;
    } finally { this.#depth = 0; }
    const events = this.#pending;
    this.#pending = [];
    for (const e of events) for (const l of this.#listeners) l(e);
    return out;
  }

  // ---- rows

  get<K extends TableName>(table: K, id: string): Tables[K] | null {
    const r = this.one<{ doc: string }>(`select doc from ${table} where id = ?`, id);
    return r ? (JSON.parse(r.doc) as Tables[K]) : null;
  }
  must<K extends TableName>(table: K, id: string): Tables[K] {
    const row = this.get(table, id);
    if (!row) throw new Missing(`That ${table.replace('_', ' ')}`);
    return row;
  }
  /** `where` is SQL over the indexed columns, or over json_extract(doc, '$.x'). */
  list<K extends TableName>(table: K, where = '1', ...args: SQLInputValue[]): Tables[K][] {
    return this.all<{ doc: string }>(`select doc from ${table} where ${where}`, ...args).map((r) => JSON.parse(r.doc) as Tables[K]);
  }

  /** The only way to change a row. Writes the rows and the event that explains them in one transaction. */
  commit<T>(what: What, fn: (w: Writer) => T): T {
    return this.tx(() => {
      const at = this.now().toISOString(), changes = new Map<string, Change>();
      const put = <K extends TableName>(table: K, row: Tables[K], had: number | null): Tables[K] => {
        const doc = JSON.stringify(row);
        const n = had === null ? this.run(`insert into ${table} (id, version, doc) values (?, ?, ?)`, row.id, row.version, doc)
          : this.run(`update ${table} set version = ?, doc = ? where id = ? and version = ?`, row.version, doc, row.id, had);
        if (!n) throw this.one(`select 1 from ${table} where id = ?`, row.id) ? new Conflict(`That ${table.replace('_', ' ')}`) : new Missing(`That ${table.replace('_', ' ')}`);
        changes.set(`${table}:${row.id}`, { table, row } as Change);
        return row;
      };
      const out = fn({
        add: (table, row) => put(table, { ...row, id: row.id ?? newId(table, this.now().getTime()), version: 1, createdAt: at, updatedAt: at } as never, null),
        set: (table, row, patch) => put(table, { ...row, ...patch, id: row.id, createdAt: row.createdAt, version: row.version + 1, updatedAt: at }, row.version),
        remove: (table, id) => { if (this.run(`delete from ${table} where id = ?`, id)) changes.set(`${table}:${id}`, { table, id, gone: true } as Change); },
      });
      const event: Omit<LogEvent, 'seq'> = { at, type: what.type, actor: what.actor ?? SYSTEM, projectId: what.projectId ?? null, jobId: what.jobId ?? null, taskId: what.taskId ?? null, text: what.text, changes: [...changes.values()] };
      const { seq } = this.one<{ seq: number }>('insert into event (at, type, actor, projectId, jobId, taskId, text, changes) values (?, ?, ?, ?, ?, ?, ?, ?) returning seq',
        at, event.type, JSON.stringify(event.actor), event.projectId, event.jobId, event.taskId, event.text, JSON.stringify(event.changes))!;
      this.#pending.push({ seq, ...event });
      return out;
    });
  }

  /** Called after each commit, in order, once the data is safely stored. */
  onEvent(fn: (event: LogEvent) => void): () => void { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  get seq(): number { return this.one<{ s: number | null }>('select max(seq) as s from event')!.s ?? 0; }
  /** Up to here the log still says what happened, but no longer how the rows changed. */
  get trimmed(): number { return this.one<{ seq: number }>('select seq from trimmed')!.seq; }
  /** Null when `since` is too far back to be replayed: send a snapshot instead. */
  eventsSince(since: number, max = 2000): LogEvent[] | null {
    if (since > this.seq || since < this.trimmed) return null;
    const rows = this.all<Record<string, string> & { seq: number }>('select * from event where seq > ? order by seq limit ?', since, max + 1);
    return rows.length > max ? null : rows.map((r) => ({ ...r, actor: JSON.parse(r.actor!), changes: JSON.parse(r.changes!) }) as unknown as LogEvent);
  }

  /**
   * Makes the part of the log before `before` small: what was only of interest while it happened goes, and of the rest the
   * words stay. The newest event always stays, because its number is where everybody counts from. Does a bit at a time, and
   * says whether there is more to do.
   */
  trimLog(before: string, passing: readonly string[], batch = 200): boolean {
    return this.tx(() => {
      const from = this.trimmed, last = this.seq - 1;
      // The numbers go up with time, so the place is found in a few looks.
      let low = from, high = last;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2), e = this.one<{ at: string }>('select at from event where seq <= ? order by seq desc limit 1', mid);
        if (!e || e.at < before) low = mid; else high = mid - 1;
      }
      const to = Math.min(low, from + batch);
      if (to <= from) return false;
      this.run(`delete from event where seq > ? and seq <= ? and (text = '' or type in (${passing.map(() => '?').join(', ')}))`, from, to, ...passing);
      this.run(`update event set changes = '[]' where seq > ? and seq <= ?`, from, to);
      this.run('update trimmed set seq = ?', to);
      return to < low;
    });
  }

  /** What a browser needs to draw every screen at once: open work, recent work, and nothing heavy. */
  snapshot(recentJobs = 60): State {
    const state = emptyState();
    const put = <K extends TableName>(t: K, rows: Tables[K][]) => { for (const r of rows) (state[t] as Record<string, Tables[K]>)[r.id] = r; };
    for (const t of ['member', 'project', 'agent', 'engine', 'connection', 'settings'] as const) put(t, this.list(t));
    const recent = `select id from job where state not in ('done','dropped') union select id from (select id from job where state in ('done','dropped') order by id desc limit ${Math.trunc(recentJobs)})`;
    put('job', this.list('job', `id in (${recent})`));
    put('task', this.list('task', `jobId in (${recent})`));
    put('decision', this.list('decision', `status = 'open'`));
    put('landing', this.list('landing', `taskId in (select id from task where jobId in (${recent}))`));
    put('run', this.list('run', `status != 'ended'`));
    const open = `select id from task where phase not in ('done','dropped')`;
    put('candidate', this.list('candidate', `id in (select json_extract(doc, '$.candidateId') from task where phase not in ('done','dropped'))`));
    put('check_result', this.list('check_result', `taskId in (${open})`));
    return state;
  }
  /** Everything about one job, for opening it. */
  jobRows(jobId: string): Change[] {
    const tasks = `select id from task where jobId = ?`;
    const of = <K extends TableName>(table: K, where: string): Change[] => this.list(table, where, jobId).map((row) => ({ table, row }) as Change);
    return [...of('job', 'id = ?'), ...of('task', 'jobId = ?'), ...of('attempt', `taskId in (${tasks})`), ...of('run', 'jobId = ?'), ...of('candidate', `taskId in (${tasks})`),
      ...of('check_result', `taskId in (${tasks})`), ...of('review', `taskId in (${tasks})`), ...of('landing', `taskId in (${tasks})`), ...of('decision', 'jobId = ?'), ...of('message', 'jobId = ?')];
  }

  /** What was said in a project, newest first, with the jobs it was said in and what was decided there. */
  feedRows(projectId: string, before: string | undefined, limit: number): { changes: Change[]; more: boolean } {
    const said = this.list('message', `jobId in (select id from job where projectId = ?)${before ? ' and id < ?' : ''} order by id desc limit ?`, projectId, ...(before ? [before] : []), limit + 1);
    const shown = said.slice(0, limit), jobs = JSON.stringify([...new Set(shown.map((m) => m.jobId))]), among = '(select value from json_each(?))';
    const of = <K extends TableName>(table: K, where: string): Change[] => this.list(table, where, jobs).map((row) => ({ table, row }) as Change);
    return { changes: [...of('job', `id in ${among}`), ...of('task', `jobId in ${among}`), ...of('decision', `jobId in ${among} and status = 'answered'`), ...shown.map((row) => ({ table: 'message', row }) as Change)], more: said.length > limit };
  }

  // ---- what agents did: high volume, outside the log

  saveStep(s: Step): void {
    this.run('insert or replace into step (runId, n, at, kind, tool, name, title, body, status, exitCode, ms) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      s.runId, s.n, s.at, s.kind, s.tool, s.name, s.title, s.body, s.status, s.exitCode, s.ms);
  }
  steps(runId: string, before = Number.MAX_SAFE_INTEGER, limit = 200): Step[] {
    return this.all<Step>('select * from step where runId = ? and n < ? order by n desc limit ?', runId, before, limit).reverse();
  }

  /** Forgets the steps of the next run that ended before `before`, and returns that run, or null when there are no more. */
  forgetSteps(before: string, after = ''): string | null {
    for (let id = after; ;) {
      const next = this.one<{ runId: string }>('select runId from step where runId > ? order by runId limit 1', id);
      if (!next) return null;
      const run = this.get('run', next.runId);
      // Runs are numbered by when they began, so everything after this one is newer still.
      if (run && run.createdAt >= before) return null;
      if (!run || (run.status === 'ended' && (run.endedAt ?? run.updatedAt) < before)) { this.run('delete from step where runId = ?', next.runId); return next.runId; }
      id = next.runId;
    }
  }

  // ---- outside effects: written down before they happen, so a crash can ask what became of them

  planEffect(key: string, kind: string, doc: unknown): 'new' | 'planned' | 'done' {
    const had = this.one<{ status: string }>('select status from effect where key = ?', key);
    if (had) return had.status === 'done' ? 'done' : 'planned';
    this.run('insert into effect (key, kind, doc, status, result, at) values (?, ?, ?, ?, null, ?)', key, kind, JSON.stringify(doc), 'planned', this.now().toISOString());
    return 'new';
  }
  finishEffect(key: string, result: unknown): void { this.run(`update effect set status = 'done', result = ? where key = ?`, JSON.stringify(result ?? null), key); }

  close(): void { this.#statements.clear(); this.db.close(); }
}
export { TABLES };
