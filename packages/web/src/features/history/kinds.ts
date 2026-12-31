/** What a line in the log is about. The server names every event; a person picks from these. */
export const KINDS = {
  important: { label: 'What matters', has: /^(job\.(created|done|dropped|budget)|task\.(landed|held|dropped)|landing\.(ejected|pr_open|reverted)|decision\.(requested|answered)|plan\.approved|project\.(added|frozen|unfrozen|archived|check\w*)|agent\.(added|archived)|connection\.|member\.(joined|changed)|settings\.changed|engine\.(changed|saved))/ },
  merges: { label: 'Merges', has: /^(landing\.|task\.(landed|approved_to_merge))/ },
  decisions: { label: 'Decisions', has: /^(decision\.|plan\.|question\.|person\.|finding\.waived)/ },
  proof: { label: 'Checks and reviews', has: /^(checks?\.|review\.|finding\.|candidate\.)/ },
  work: { label: 'Agents at work', has: /^(run\.|slot\.|attempt\.|task\.|message\.|job\.message)/ },
  setup: { label: 'Setup and people', has: /^(project\.|agent\.|engine\.|connection\.|member\.|settings\.|system\.)/ },
  all: { label: 'Everything', has: /./ },
} as const;
export type LogKind = keyof typeof KINDS;
export const isKind = (kind: LogKind, type: string): boolean => KINDS[kind].has.test(type);
