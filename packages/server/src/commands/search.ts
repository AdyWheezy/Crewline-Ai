import { createHash } from 'node:crypto';
import type { Change, SearchHit, TableName, Tables } from '@crewline/protocol';
import type { Handlers } from '../ports.ts';
import type { Store } from '../store/store.ts';
import type { Outside } from './shared.ts';

const KINDS = ['job', 'task', 'message', 'project', 'agent'] as const;
type Kind = (typeof KINDS)[number];
const isKind = (t: TableName): t is Kind => (KINDS as readonly string[]).includes(t);
interface Entry { jobId: string | null; projectId: string | null; title: string; body: string }
/** Notes down how far the index has read, so a crash only costs what came after it. */
const MARK = 1;
const WAIT = 250, SPLIT = /[^\p{L}\p{N}]+/u;

/** The index has no key of its own, so each entry's place in it is worked out from its id. 52 bits, never the mark's. */
const place = (id: string): number => createHash('sha256').update(id).digest().readUIntBE(0, 6) * 16 + 2;

/** The full-text index. Fed by the log, a moment behind it, and always caught up before a search. */
export class Search {
  readonly #store: Store;
  #dirty = new Map<string, Change>();
  #seq = 0;
  #timer: NodeJS.Timeout | null = null;
  #stop: () => void;

  constructor(store: Store) {
    this.#store = store;
    this.#stop = store.onEvent((e) => {
      this.#seq = e.seq;
      for (const c of e.changes) if (isKind(c.table)) this.#dirty.set('gone' in c ? c.id : c.row.id, c);
      if (this.#dirty.size) this.#timer ??= setTimeout(() => this.flush(), WAIT).unref();
    });
    this.#catchUp();
  }

  #catchUp(): void {
    const mark = this.#store.one<{ body: string }>('select body from search where rowid = ?', MARK);
    this.#seq = this.#store.seq;
    // What the log no longer tells in full is read from the rows themselves.
    if (mark && Number(mark.body) <= this.#seq && Number(mark.body) >= this.#store.trimmed) {
      for (const { changes } of this.#store.all<{ changes: string }>('select changes from event where seq > ? order by seq', Number(mark.body)))
        for (const c of JSON.parse(changes) as Change[]) if (isKind(c.table)) this.#dirty.set('gone' in c ? c.id : c.row.id, c);
    } else {
      this.#store.run('delete from search');
      for (const table of KINDS) for (const row of this.#store.list(table)) this.#dirty.set(row.id, { table, row } as Change);
    }
    this.flush();
  }

  #entry<K extends Kind>(kind: K, row: Tables[K]): Entry {
    switch (kind) {
      case 'job': { const j = row as Tables['job']; return { jobId: j.id, projectId: j.projectId, title: j.title, body: [this.#ref(j), j.ask, j.summary, j.plan?.goal].filter(Boolean).join('\n') }; }
      case 'task': { const t = row as Tables['task']; return { jobId: t.jobId, projectId: t.projectId, title: t.title, body: t.contract.goal }; }
      case 'message': { const m = row as Tables['message'], job = this.#store.get('job', m.jobId); return { jobId: m.jobId, projectId: job?.projectId ?? null, title: '', body: [m.text, ...m.attachments.map((a) => a.name)].join('\n') }; }
      case 'project': { const p = row as Tables['project']; return { jobId: null, projectId: p.id, title: p.name, body: [p.key, ...p.notes].join('\n') }; }
      default: { const a = row as Tables['agent']; return { jobId: null, projectId: null, title: a.name, body: [a.role, a.engine, a.model, a.instructions].filter(Boolean).join('\n') }; }
    }
  }
  #ref(job: Tables['job']): string { return `${this.#store.get('project', job.projectId)?.key ?? ''}-${job.num}`; }

  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#dirty.size && this.#store.one('select 1 from search where rowid = ?', MARK)) return;
    const dirty = this.#dirty;
    this.#dirty = new Map();
    this.#store.tx(() => {
      for (const [id, change] of dirty) {
        const at = place(id);
        if ('gone' in change) { this.#store.run('delete from search where rowid = ?', at); continue; }
        const kind = change.table as Kind, e = this.#entry(kind, change.row as Tables[Kind]);
        const had = this.#store.one<{ title: string; body: string }>('select title, body from search where rowid = ?', at);
        // Rows change far more often than their words do.
        if (had?.title === e.title && had.body === e.body) continue;
        if (had) this.#store.run('delete from search where rowid = ?', at);
        this.#store.run('insert into search (rowid, kind, id, jobId, projectId, title, body) values (?, ?, ?, ?, ?, ?, ?)', at, kind, id, e.jobId, e.projectId, e.title, e.body);
      }
      this.#store.run('delete from search where rowid = ?', MARK);
      this.#store.run(`insert into search (rowid, kind, id, title, body) values (?, 'mark', '', '', ?)`, MARK, String(this.#seq));
    });
  }

  find(typed: string, projectId?: string, limit = 40): SearchHit[] {
    this.flush();
    // Each word is quoted, so nothing typed is read as search syntax. The last may be half typed.
    const words = typed.split(SPLIT).filter(Boolean).slice(0, 12);
    if (!words.length) return [];
    const rows = this.#store.all<{ kind: Kind; id: string; jobId: string | null; projectId: string | null; title: string; snippet: string }>(
      `select kind, id, jobId, projectId, title, snippet(search, 5, '', '', '…', 16) as snippet from search
       where search match ? and kind != 'mark' ${projectId ? 'and projectId = ?' : ''} order by bm25(search, 0, 0, 0, 0, 6, 1), rowid desc limit ?`,
      `{title body} : (${words.map((w) => `"${w}"*`).join(' AND ')})`, ...(projectId ? [projectId] : []), limit);
    return rows.flatMap((r) => {
      const row = this.#store.get(r.kind, r.id);
      return row ? [{ ...r, title: r.title || this.#store.get('job', r.jobId ?? '')?.title || 'Message', at: row.updatedAt }] : [];
    });
  }
  close(): void { this.#stop(); this.flush(); }
}

export const search = ({ search: index }: Outside): Handlers => ({
  search: (_, { q, projectId }) => ({ hits: index.find(q, projectId) }),
});
