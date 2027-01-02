import { redactAll } from '../auth/redact.ts';
import type { Ctx } from './context.ts';
import { clip, oneLine } from './text.ts';
import type { AgentEvent, Step, ToolKind } from './types.ts';

const BODY = 20_000, LIVE_EVERY = 80, SAVE_EVERY = 400;

/**
 * What an engine reports, without secrets, before anything reads it or cuts it short. Text that is still coming in is left as it
 * is, because half a secret doesn't look like one: the recorder does that when it has all of it.
 */
export const withoutSecrets = (ctx: Ctx, e: AgentEvent): AgentEvent => (e.type === 'message.delta' || e.type === 'tool.output' || e.type === 'turn.completed' ? e : redactAll((t) => ctx.s.vault.redact(t), e));

/** Turns what an engine reports into the lines a person reads, and into one sentence about right now. */
export class Recorder {
  #ctx: Ctx; #runId: string; #who: string; #redact: (t: string) => string;
  #n = 0;
  #tools = new Map<string, { step: Step; at: number; saved: number }>();
  #texts = new Map<string, { text: string; sent: number }>();
  /** The latest sentence, for example "Atlas is running the tests". */
  sentence: string;
  /** The last thing the agent said in full. */
  lastText = '';

  constructor(ctx: Ctx, runId: string, who: string) {
    this.#ctx = ctx; this.#runId = runId; this.#who = who; this.sentence = `${who} is getting started`;
    this.#redact = (t) => ctx.s.vault.redact(t);
  }
  get count(): number { return this.#n; }

  note(title: string, body: string | null = null): void { this.#save(this.#make('note', title, body)); }

  on(e: AgentEvent): void {
    switch (e.type) {
      case 'message.delta': {
        if (e.childOf) return;
        const t = this.#texts.get(e.id) ?? { text: '', sent: 0 };
        t.text += e.text; this.#texts.set(e.id, t);
        const now = Date.now();
        // Redacted as a whole, because a secret can arrive in two halves.
        if (now - t.sent >= LIVE_EVERY) { t.sent = now; this.#ctx.s.sink.live(this.#runId, this.#redact(t.text)); }
        return;
      }
      case 'message.completed': {
        this.#texts.delete(e.id);
        if (!e.childOf) { this.#ctx.s.sink.live(this.#runId, ''); this.lastText = this.#redact(e.text); }
        if (e.text.trim()) this.#save(this.#make('message', oneLine(e.text, 200), e.text));
        return;
      }
      case 'reasoning': if (e.text.trim()) { this.sentence = `${this.#who} is thinking`; this.#save(this.#make('reasoning', oneLine(e.text, 200), e.text)); } return;
      case 'tool.started': {
        const step = { ...this.#make('tool', oneLine(e.title, 200), null), tool: e.kind, name: e.name, status: 'running' as const };
        this.#tools.set(e.id, { step, at: Date.now(), saved: Date.now() });
        this.sentence = `${this.#who} ${doing(e.kind, e.title, e.name)}`;
        this.#save(step);
        return;
      }
      case 'tool.output': {
        const t = this.#tools.get(e.id);
        if (!t) return;
        // Before the start is cut off, because that could cut through a secret.
        t.step = { ...t.step, body: clipEnd(this.#redact((t.step.body ?? '') + e.chunk)) };
        if (Date.now() - t.saved >= SAVE_EVERY) { t.saved = Date.now(); this.#save(t.step); }
        return;
      }
      case 'tool.completed': {
        const t = this.#tools.get(e.id);
        if (!t) return;
        this.#tools.delete(e.id);
        const diff = e.files?.map((f) => f.diff ?? `${f.change} ${f.path}`).join('\n');
        this.#save({ ...t.step, status: e.status, exitCode: e.exitCode ?? null, ms: Date.now() - t.at, body: clipEnd(e.output ?? diff ?? t.step.body ?? '') || null });
        return;
      }
      case 'plan.updated': this.#save(this.#make('plan', `${e.steps.filter((s) => s.status === 'done').length} of ${e.steps.length} steps done`, e.steps.map((s) => `${s.status === 'done' ? '[x]' : s.status === 'active' ? '[>]' : '[ ]'} ${s.text}`).join('\n'))); return;
      case 'notice': this.#save(this.#make('notice', oneLine(e.message, 200), e.message.length > 200 ? e.message : null)); return;
      default:
    }
  }
  /** Closes what was still open when the run ended. */
  end(): void {
    for (const { step, at } of this.#tools.values()) this.#save({ ...step, status: 'cancelled', ms: Date.now() - at });
    this.#tools.clear();
    if (this.#texts.size) this.#ctx.s.sink.live(this.#runId, '');
  }

  #make(kind: Step['kind'], title: string, body: string | null): Step {
    return { runId: this.#runId, n: ++this.#n, at: this.#ctx.store.now().toISOString(), kind, tool: null, name: null, title, body, status: null, exitCode: null, ms: null };
  }
  #save(step: Step): void {
    const safe = { ...step, title: this.#redact(step.title), body: step.body === null ? null : clip(this.#redact(step.body), BODY) };
    this.#ctx.store.saveStep(safe);
    this.#ctx.s.sink.step(safe);
  }
}
/** The end of a long output says how it went, so that is the part to keep. */
const clipEnd = (text: string): string => (text.length > BODY ? `(the start was left out)\n${text.slice(-BODY + 100)}` : text);

export function doing(kind: ToolKind, title: string, name = ''): string {
  const about = oneLine(title, 80), file = about.replace(/^(?:read|edit|write|create|update|delete|reading|editing|writing)\s+/i, '');
  switch (kind) {
    case 'read': return `is reading ${file}`;
    case 'edit': return `is editing ${file}`;
    case 'search': return 'is searching the project';
    case 'fetch': return 'is reading a page on the web';
    case 'subagent': return 'is working on a part of it';
    case 'mcp': return /submit/.test(`${name} ${title}`) ? 'is handing in the work' : /ask/.test(name) ? 'is asking a question' : 'is reading the brief';
    case 'execute':
      if (/\b(?:test|tests|vitest|jest|pytest|playwright|mocha|rspec|phpunit)\b/i.test(title)) return 'is running the tests';
      if (/\b(?:tsc|typecheck|mypy|pyright)\b/i.test(title)) return 'is checking the types';
      if (/\b(?:lint|eslint|oxlint|ruff|clippy|prettier|fmt|format)\b/i.test(title)) return 'is tidying the code';
      if (/\bgit\s+commit\b/i.test(title)) return 'is saving its work';
      if (/\bgit\b/i.test(title)) return 'is looking at the history';
      if (/\b(?:npm|pnpm|yarn|pip|cargo|bundle|composer)\s+(?:ci|i|install|add)\b/i.test(title)) return 'is installing what the project needs';
      if (/\b(?:build|make|compile)\b/i.test(title)) return 'is building the project';
      return `is running ${about}`;
    default: return 'is working';
  }
}
