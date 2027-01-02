import { emptyState, reduce, type Change, type Edition, type LogEvent, type Member, type Refusal, type Row, type Snapshot, type State, type Step, type TableName, type Tables } from '@crewline/protocol';
import { createStore } from 'zustand/vanilla';

/**
 * A change shown before the server has confirmed it. It goes when the real row moves on, when `settled` says so,
 * or when the server refuses. `row` adds something new; `patch` changes something that exists.
 */
export type Guess = {
  [K in TableName]: { table: K; id: string; patch: Partial<Tables[K]>; settled?: undefined } | { table: K; id: string; row: Tables[K]; settled: (truth: State) => boolean }
}[TableName];
type Held = Guess & { key: number; since: number };

export interface App {
  stage: 'opening' | 'signed-out' | 'ready';
  /** What the sign-in screen should show. */
  gate: Pick<Refusal, 'next' | 'edition' | 'getLink'> | null;
  me: Member | null; edition: Edition; version: string; demo: boolean;
  /** What starts the demo on the computer where Crewline runs. */
  tryDemo: string;
  seq: number | null;
  /** What the server said, and nothing else. */
  truth: State;
  /** What the screen shows: the truth, with this person's own unconfirmed actions on top. */
  data: State;
  guesses: Held[];
  /** 'live' only while events are arriving. `lostAt` is when they stopped. */
  link: 'connecting' | 'live' | 'lost'; lostAt: number | null;
  /** True until this page has heard from the server: what is shown may be old. */
  old: boolean;
  /** Goes up with each whole snapshot. Those hold no details, so an open job asks for its own again. */
  epoch: number;
  steps: Record<string, Step[]>;
  /** Text an agent is writing right now, by run. */
  writing: Record<string, string>;
}
const fresh = (): App => ({
  stage: 'opening', gate: null, me: null, edition: 'solo', version: '', demo: false, tryDemo: 'crewline demo', seq: null, truth: emptyState(), data: emptyState(), guesses: [],
  link: 'connecting', lostAt: null, old: true, epoch: 0, steps: {}, writing: {},
});
export const app = createStore<App>(fresh);

const painted = new WeakMap<object, { from: Row; to: Row }>();
/** Lays the guesses over the truth. Rows nobody guessed about keep their identity. */
export function paint(truth: State, guesses: readonly Held[]): State {
  if (!guesses.length) return truth;
  const next = { ...truth };
  const copied = new Set<TableName>();
  for (const g of guesses) {
    const real = next[g.table][g.id];
    let row: Row | undefined;
    if (g.settled) row = real ?? g.row;
    else if (real) {
      const had = painted.get(g);
      row = had?.from === real ? had.to : { ...real, ...g.patch };
      painted.set(g, { from: real, to: row });
    }
    if (!row || row === real) continue;
    if (!copied.has(g.table)) { (next as Record<string, unknown>)[g.table] = { ...next[g.table] }; copied.add(g.table); }
    (next[g.table] as Record<string, Row>)[g.id] = row;
  }
  return next;
}
const waiting = (truth: State, g: Held): boolean => (g.settled ? !g.settled(truth) : truth[g.table][g.id]?.version === g.since);

function show(patch: Partial<App>): void {
  app.setState((s) => {
    const truth = patch.truth ?? s.truth;
    const all = patch.guesses ?? s.guesses, guesses = all.filter((g) => waiting(truth, g));
    const data = truth === s.truth && guesses.length === s.guesses.length && guesses.every((g, i) => g === s.guesses[i]) ? s.data : paint(truth, guesses);
    // Your own name and role change like any other row.
    const me = s.me && truth.member[s.me.id] ? truth.member[s.me.id]! : s.me;
    return { me, ...patch, truth, guesses, data };
  });
}

/** Puts a whole snapshot in place, but keeps every row object that didn't change, so nothing redraws for no reason. */
export function load(snapshot: Snapshot, old = false): void {
  const before = app.getState().truth;
  const state = snapshot.state;
  if (snapshot.settings && !state.settings[snapshot.settings.id]) state.settings = { ...state.settings, [snapshot.settings.id]: snapshot.settings };
  const truth = { ...emptyState() };
  for (const table of Object.keys(truth) as TableName[]) {
    const was = before[table] as Record<string, Row>, now = (state[table] ?? {}) as Record<string, Row>;
    let same = Object.keys(was).length === Object.keys(now).length;
    const rows: Record<string, Row> = {};
    for (const [id, row] of Object.entries(now)) {
      const had = was[id];
      if (had && had.version === row.version && had.updatedAt === row.updatedAt) rows[id] = had;
      else { rows[id] = row; same = false; }
    }
    (truth as Record<string, unknown>)[table] = same ? was : rows;
  }
  show({ truth, seq: snapshot.seq, me: snapshot.me, edition: snapshot.edition, version: snapshot.version, demo: snapshot.demo, stage: 'ready', gate: null, old, epoch: app.getState().epoch + 1 });
}
export function hear(events: readonly LogEvent[]): void {
  if (!events.length) return;
  show({ truth: reduce(app.getState().truth, events), seq: Math.max(app.getState().seq ?? 0, events.at(-1)!.seq) });
}
/** Rows that came as the answer to a request. An older one never replaces a newer one. */
export function put(changes: readonly Change[]): void {
  if (changes.length) show({ truth: reduce(app.getState().truth, [{ changes } as LogEvent]) });
}
let key = 0;
/** Shows guesses at once and returns how to take them back. */
export function guess(list: readonly Guess[]): () => void {
  const held = list.map((g): Held => Object.assign({ key: ++key, since: app.getState().truth[g.table][g.id]?.version ?? -1 }, g));
  show({ guesses: [...app.getState().guesses, ...held] });
  return () => { if (app.getState().guesses.some((g) => held.includes(g))) show({ guesses: app.getState().guesses.filter((g) => !held.includes(g)) }); };
}

const MAX_STEPS = 5000;
/** Adds or replaces steps, in order. Long runs keep the newest in memory; older ones are asked for again. */
export function mergeSteps(had: readonly Step[], more: readonly Step[]): Step[] {
  if (!had.length || had.at(-1)!.n < (more[0]?.n ?? 0) && more.every((s, i) => i === 0 || more[i - 1]!.n < s.n)) return [...had, ...more].slice(-MAX_STEPS);
  const by = new Map(had.map((s) => [s.n, s]));
  for (const s of more) by.set(s.n, s);
  return [...by.values()].sort((a, b) => a.n - b.n).slice(-MAX_STEPS);
}
export const addSteps = (runId: string, more: readonly Step[]): void => { if (more.length) app.setState((s) => ({ steps: { ...s.steps, [runId]: mergeSteps(s.steps[runId] ?? [], more) } })); };
export const setWriting = (runId: string, text: string): void => app.setState((s) => ({ writing: { ...s.writing, [runId]: text } }));
export const forgetRun = (runId: string): void => app.setState((s) => {
  const steps = { ...s.steps }, writing = { ...s.writing };
  delete steps[runId]; delete writing[runId];
  return { steps, writing };
});
export const signedOut = (gate: App['gate']): void => app.setState({ ...fresh(), stage: 'signed-out', gate });
