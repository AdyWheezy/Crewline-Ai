/**
 * The Claude models agents can run on, with what each is best for and how quickly it uses your Claude limits.
 * The web app's model pickers and the Project Manager's agent tools both use this list. Agents can still be set to
 * any other model id the plan includes.
 */
export type ModelInfo = { id: string; name: string; use: string; usage: 'high' | 'medium' | 'low' };

export const MODELS: ModelInfo[] = [
  { id: 'claude-fable-5-2', name: 'Fable 5.2', use: 'The hardest problems: deep reasoning and long, complex builds', usage: 'high' },
  { id: 'claude-opus-5-5', name: 'Opus 5.5', use: 'Complex coding, planning and reviews', usage: 'high' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', use: 'Everyday coding, reviews and conversation', usage: 'medium' },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', use: 'Quick, simple tasks: triage, summaries and small edits', usage: 'low' },
];

/** One line per model, for tool descriptions. */
export const MODEL_GUIDE = MODELS.map((m) => `${m.id} (${m.use.charAt(0).toLowerCase() + m.use.slice(1)}; ${m.usage} usage)`).join(', ');
