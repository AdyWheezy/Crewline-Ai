import { oneLine } from '../shared/index.ts';
import type { Brief } from './brief.ts';
import { darkTheme } from './parts/dark-theme.ts';
import { dateWords } from './parts/date-words.ts';
import { dueList } from './parts/due-list.ts';
import { duePage } from './parts/due-page.ts';
import { monthEnd } from './parts/month-end.ts';
import type { Look, Part } from './parts/part.ts';
import { reorder } from './parts/reorder.ts';

/** Something a person can ask the demo for, and get. */
export interface Request { ask: string; about: RegExp; title: string; goal: string; parts: Part[]; decisions: string[]; notDoing: string[]; thinking: string; intro: string }

const single = (ask: string, part: Part, about: RegExp, thinking: string, notDoing: string[] = []): Request =>
  ({ ask, about, title: part.title, goal: part.goal, parts: [part], decisions: [], notDoing, thinking, intro: 'This is one small piece of work, so I kept it as one task.' });

export const REQUESTS: Request[] = [
  {
    ask: 'Add due dates to tasks and fix the failing test', about: /due ?dates?|deadline|failing test/i,
    title: 'Due dates, and a fix for the failing test',
    goal: 'People can give a task a due date and see which ones are late. The test that fails today passes.',
    parts: [monthEnd, dueList, duePage],
    decisions: ["A due date is text such as '2026-04-01', or null. No times and no time zones.", 'The date is the third argument of addTask, and is kept as task.due.'],
    notDoing: ['Reminders', 'Changing the date of a task that is already in the list'],
    thinking: 'The failing test is about dates, and due dates will lean on that same code, so it has to come first. After that, keeping the date and showing it touch different files and can be done side by side.',
    intro: 'Three tasks. The failing test goes first, because nothing can be merged while it fails and due dates depend on that code. The other two touch different files, so two people can work at once.',
  },
  single(reorder.title, reorder, reorder.about, 'The list is already sorted in one place, so moving a task belongs there too. Buttons are simpler than dragging and work for everybody.', ['Dragging with the mouse']),
  single(darkTheme.title, darkTheme, darkTheme.about, 'All the colours are variables at the top of styles.css. That makes this a small change.'),
  single('Write a test for the date parser', dateWords, dateWords.about, 'The parser understands more than its tests check. This is only about tests, so the code stays as it is.', ['Changing how the parser works']),
];
const PARTS = REQUESTS.flatMap((r) => r.parts);

/** Which request the person's words match, as long as this really is the sample project and it hasn't been done before. */
export async function requestFor(words: string, look: Look): Promise<Request | null> {
  const found = REQUESTS.find((r) => r.ask.toLowerCase() === words.trim().toLowerCase()) ?? REQUESTS.find((r) => r.about.test(words));
  if (!found) return null;
  const states = await Promise.all(found.parts.map((p) => p.state(look)));
  const left = found.parts.filter((_, i) => states[i] !== 'done');
  if (states.includes('no') || !left.length) return null;
  if (left.length === found.parts.length) return found;
  return { ...found, parts: left, title: left.length === 1 ? left[0]!.title : 'Due dates', goal: left.length === 1 ? left[0]!.goal : 'People can give a task a due date and see which ones are late.',
    thinking: 'Part of this is in the project already. Planning it again would only waste time.', intro: `Part of this is done already, so I only planned what is missing. ${left.length === 1 ? 'That is one task.' : 'The two tasks touch different files, so two people can work at once.'}` };
}

/** The parts a task covers: one when it came from a plan, all of them when somebody skipped the plan. */
export function partsFor(brief: Pick<Brief, 'title' | 'goal'>): Part[] {
  const same = PARTS.find((p) => p.title === brief.title) ?? PARTS.find((p) => p.goal === brief.goal);
  if (same) return [same];
  const whole = [brief.goal, brief.title].flatMap((words) => REQUESTS.filter((r) => r.ask.toLowerCase() === words.trim().toLowerCase()))[0];
  if (whole) return whole.parts;
  const words = `${brief.title}\n${brief.goal}`;
  if (/due ?date/i.test(words) && /failing test/i.test(words)) return REQUESTS[0]!.parts;
  const part = PARTS.find((p) => p.about.test(brief.title)) ?? PARTS.find((p) => p.about.test(words));
  return part ? [part] : REQUESTS.find((r) => r.about.test(words))?.parts ?? [];
}

export const slug = (text: string): string => oneLine(text, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-$/, '') || 'request';
