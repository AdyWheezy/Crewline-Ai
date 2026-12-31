import type { LogEvent, ServerFrame, Snapshot, Step } from '@crewline/protocol';
import type { StepSink } from '../ports.ts';
import type { Store } from '../store/store.ts';

/** One open tab, as the hub sees it. */
export interface Line {
  send(frame: string): void;
  /** Bytes handed over that the other end hasn't taken yet. */
  readonly waiting: number;
  close(code: number, reason: string): void;
  kill(): void;
}
export interface Tab { line: Line; memberId: string; session: string; seq: number | null; runs: Set<string>; behindSince: number | null }
export interface HubOptions { tick?: number; tooMuch?: number; patience?: number }

/** Sends what changes to every open tab: events to all, and an agent's steps only to those looking at that run. */
export class Hub implements StepSink {
  readonly tabs = new Set<Tab>();
  readonly #store: Store;
  readonly #snapshot: (memberId: string) => Snapshot | null;
  readonly #tick: number;
  readonly #tooMuch: number;
  readonly #patience: number;
  #events: LogEvent[] = [];
  #steps = new Map<string, Map<number, Step>>();
  #live = new Map<string, string>();
  #liveChanged = new Set<string>();
  #soon: NodeJS.Immediate | null = null;
  #timer: NodeJS.Timeout | null = null;
  #stop: () => void;

  constructor(store: Store, snapshot: (memberId: string) => Snapshot | null, { tick = 50, tooMuch = 4 * 1024 * 1024, patience = 60_000 }: HubOptions = {}) {
    this.#store = store; this.#snapshot = snapshot; this.#tick = tick; this.#tooMuch = tooMuch; this.#patience = patience;
    this.#stop = store.onEvent((e) => { this.#events.push(e); this.#soon ??= setImmediate(() => this.#sendEvents()); });
  }

  // ---- what the server has to say

  /** Commits made in one go travel together, and are turned into text once however many tabs are open. */
  #sendEvents(): void {
    this.#soon = null;
    const events = this.#events;
    this.#events = [];
    if (!events.length) return;
    const last = events.at(-1)!.seq;
    let whole: string | null = null;
    for (const tab of this.tabs) {
      if (tab.seq === null || tab.behindSince !== null || tab.seq >= last) continue;
      const fresh = tab.seq < events[0]!.seq ? null : events.filter((e) => e.seq > tab.seq!);
      this.#send(tab, fresh ? text({ t: 'events', events: fresh }) : (whole ??= text({ t: 'events', events })));
      tab.seq = last;
    }
  }

  step(step: Step): void {
    let of = this.#steps.get(step.runId);
    if (!of) this.#steps.set(step.runId, (of = new Map()));
    of.set(step.n, step);
    this.#later();
  }
  /** The whole text so far, not only what was added. */
  live(runId: string, words: string): void {
    if (words) this.#live.set(runId, words); else this.#live.delete(runId);
    this.#liveChanged.add(runId);
    this.#later();
  }
  #later(): void { this.#timer ??= setTimeout(() => this.#flush(), this.#tick); }

  #flush(): void {
    this.#timer = null;
    const steps = this.#steps, changed = this.#liveChanged;
    this.#steps = new Map(); this.#liveChanged = new Set();
    const toWatchers = (runId: string, frame: () => ServerFrame): void => {
      let said: string | null = null;
      for (const tab of this.tabs) if (tab.runs.has(runId) && tab.behindSince === null) this.#send(tab, (said ??= text(frame())));
    };
    for (const [runId, of] of steps) toWatchers(runId, () => ({ t: 'steps', runId, steps: [...of.values()].sort((a, b) => a.n - b.n) }));
    for (const runId of changed) toWatchers(runId, () => ({ t: 'live', runId, text: this.#live.get(runId) ?? '' }));
  }

  // ---- what a tab asks for

  hello(tab: Tab, since: number | null): void {
    tab.behindSince = null;
    const missed = since === null ? null : this.#store.eventsSince(since);
    if (missed) {
      tab.seq = this.#store.seq;
      // Sent even when nothing was missed, so the tab knows it is up to date.
      this.#send(tab, text({ t: 'events', events: missed }));
    } else this.#snap(tab);
  }
  #snap(tab: Tab): void {
    const snapshot = this.#snapshot(tab.memberId);
    if (!snapshot) return this.drop(tab, 'signed-out');
    tab.seq = snapshot.seq;
    this.#send(tab, text({ t: 'snapshot', snapshot }), true);
  }
  watch(tab: Tab, runs: string[]): void {
    const had = tab.runs;
    tab.runs = new Set(runs);
    for (const runId of tab.runs) if (!had.has(runId) && this.#live.has(runId)) this.#send(tab, text({ t: 'live', runId, text: this.#live.get(runId)! }));
  }
  pong(tab: Tab): void { this.#send(tab, text({ t: 'pong' })); }

  // ---- slow and leaving tabs

  /** A snapshot may be larger than the limit by itself, so it doesn't count as falling behind. */
  #send(tab: Tab, frame: string, always = false): void {
    if (tab.behindSince !== null) return;
    if (!always && tab.line.waiting > this.#tooMuch) {
      tab.behindSince = Date.now();
      tab.line.send(text({ t: 'bye', reason: 'behind' }));
      return;
    }
    tab.line.send(frame);
  }
  /** Called every second or so. A tab that has caught its breath gets a fresh start on the same connection. */
  tend(now = Date.now()): void {
    for (const tab of this.tabs) {
      if (tab.behindSince === null) continue;
      if (tab.line.waiting < this.#tooMuch / 8) { tab.behindSince = null; this.#snap(tab); }
      else if (now - tab.behindSince > this.#patience) { this.tabs.delete(tab); tab.line.kill(); }
    }
  }
  drop(tab: Tab, reason: 'signed-out' | 'restarting'): void {
    if (!this.tabs.delete(tab)) return;
    tab.line.send(text({ t: 'bye', reason }));
    tab.line.close(reason === 'signed-out' ? 4401 : 1012, reason);
  }
  close(): void {
    this.#stop();
    if (this.#soon) { clearImmediate(this.#soon); this.#sendEvents(); }
    if (this.#timer) clearTimeout(this.#timer);
    for (const tab of this.tabs) this.drop(tab, 'restarting');
  }
}
const text = (frame: ServerFrame): string => JSON.stringify(frame);
