import { mayLandAlone, type Candidate, type CheckWith, type EvidenceRow, type Risk } from '@crewline/protocol';

export const PRESETS: { value: CheckWith['preset']; label: string; hint: string }[] = [
  { value: 'everything', label: 'Everything', hint: 'You approve every merge. Good for the first week' },
  { value: 'important', label: 'Important things', hint: 'Small, low-risk work that is shown to work merges by itself. The rest waits for you' },
  { value: 'problems', label: 'Only problems', hint: 'Work merges by itself when the checks and the review pass and nothing stands out' },
];

interface Example { what: string; risk: Risk; lines: number; shown: boolean; flags: Candidate['flags'] }
const EXAMPLES: Example[] = [
  { what: 'A small fix with a test that shows it works', risk: 'low', lines: 24, shown: true, flags: [] },
  { what: 'A new page, tested and reviewed', risk: 'normal', lines: 260, shown: true, flags: [] },
  { what: 'Work where one thing you asked for has no test', risk: 'low', lines: 40, shown: false, flags: [] },
  { what: 'A change that adds a dependency', risk: 'low', lines: 12, shown: true, flags: ['dependency'] },
  { what: 'A change to a protected path', risk: 'low', lines: 8, shown: true, flags: ['protected-path'] },
];
const row = (shown: boolean): EvidenceRow => ({ criterion: { id: 'a', text: '', proof: 'test' }, state: shown ? 'shown' : 'not_shown', why: '', checkId: null, files: [], proven: shown });

/** What would happen with some everyday work. Asked of the very rule that decides about real merges, so the page can't promise something else. */
export function examples(checkWith: CheckWith, hasCheck: boolean): { what: string; asks: boolean; why: string }[] {
  const checks = hasCheck ? [{ id: 'c', name: '', command: '', required: true, timeoutSec: 1, version: 1, approvedBy: 'x' }] : [];
  return EXAMPLES.map((e) => {
    const flags = e.flags.filter((f) => f !== 'dependency' || checkWith.dependencies);
    const contract = { goal: '', acceptance: [], outOfScope: [], expectedPaths: [], provides: [], consumes: [], risk: e.risk };
    const { ok, why } = mayLandAlone({ checkWith, checks }, { contract }, { flags, added: e.lines, removed: 0 }, [row(e.shown)]);
    return { what: e.what, asks: !ok, why };
  });
}
/** Stops for a person whatever is chosen. */
export const ALWAYS = ['Plans with more than one task', 'Work marked as high risk', 'Changes to existing tests', 'Changes to settings, scripts and lock files that checks may use', 'Very large changes and binary files', 'Anything while no required check is approved'];
