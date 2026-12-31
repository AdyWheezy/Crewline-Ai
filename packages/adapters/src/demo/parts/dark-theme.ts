import { edit, lineOf } from './part.ts';
import type { Part } from './part.ts';

const SCRIPT = `const KEY = 'todo.theme';

export const nextTheme = (theme) => (theme === 'dark' ? 'light' : 'dark');

/** What the person chose last time, or else what their computer uses. */
export function firstTheme(saved, prefersDark) {
  if (saved === 'dark' || saved === 'light') return saved;
  return prefersDark ? 'dark' : 'light';
}

export function startTheme(page, storage, prefersDark) {
  const button = page.getElementById('theme');
  let theme = firstTheme(storage.getItem(KEY), prefersDark);

  const use = () => {
    page.documentElement.dataset.theme = theme;
    button.textContent = nextTheme(theme) === 'dark' ? 'Dark theme' : 'Light theme';
  };
  button.addEventListener('click', () => {
    theme = nextTheme(theme);
    storage.setItem(KEY, theme);
    use();
  });
  use();
}
`;
const TESTS = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstTheme, startTheme } from '../src/theme.js';

test('starts with what the computer uses', () => {
  assert.equal(firstTheme(null, true), 'dark');
  assert.equal(firstTheme(null, false), 'light');
});

test('what the person chose wins', () => {
  assert.equal(firstTheme('light', true), 'light');
  assert.equal(firstTheme('something else', false), 'light');
});

test('the button switches the theme and remembers it', () => {
  const saved = new Map();
  let click;
  const button = { textContent: '', addEventListener: (_name, listener) => { click = listener; } };
  const page = { getElementById: () => button, documentElement: { dataset: {} } };
  startTheme(page, { getItem: () => null, setItem: (key, value) => saved.set(key, value) }, false);
  assert.equal(page.documentElement.dataset.theme, 'light');
  assert.equal(button.textContent, 'Dark theme');
  click();
  assert.equal(page.documentElement.dataset.theme, 'dark');
  assert.deepEqual([...saved.values()], ['dark']);
});
`;
const COLOURS = `
:root[data-theme='dark'] {
  --page: #191815;
  --card: #23211d;
  --text: #f0ede6;
  --muted: #a59f92;
  --line: #3a372f;
  --accent: #7cc4ae;
  --accent-text: #14211d;
  --alert: #ff9384;
  color-scheme: dark;
}

.top button {
  margin-left: auto;
}
`;
const START = `    <script type="module">
      import { startTheme } from './src/theme.js';
      startTheme(document, localStorage, matchMedia('(prefers-color-scheme: dark)').matches);
    </script>
`;

export const darkTheme: Part = {
  key: 'theme', title: 'Add a dark theme',
  goal: 'Add a dark theme with a button to switch. Start with what the computer uses, and remember what the person chooses.',
  about: /dark (theme|mode)/i,
  acceptance: [
    { id: 'A1', text: "The page starts in the theme the person's computer uses", proof: 'test', seen: 'firstTheme falls back to the setting of the computer, and it is tested both ways.' },
    { id: 'A2', text: 'A button switches the theme, and the choice is remembered', proof: 'test', seen: 'startTheme saves the choice under its own key, and a test clicks the button.' },
    { id: 'A3', text: 'The dark colours are easy to read', proof: 'person', seen: 'Text and background are far apart in lightness. Whether it looks right is for you to say.' },
  ],
  paths: ['index.html', 'styles.css', 'src/theme.js', 'test/theme.test.js'], risk: 'normal',
  checklist: ['Pick the colours', 'Add the button', 'Remember the choice', 'Add tests'],

  async state(look) {
    if (await look('src/theme.js')) return 'done';
    return (await look('styles.css'))?.includes('--accent-text') && (await look('index.html'))?.includes('<p id="today" class="muted"></p>\n') ? 'fits' : 'no';
  },
  async build(agent, job) {
    await agent.read('styles.css');
    await agent.read('index.html');
    await agent.say('Good news: every colour here is already a variable, so a dark theme is one more set of values. The rest is a button and remembering the choice.');
    await agent.write('styles.css', `${(await agent.peek('styles.css') ?? '').trimEnd()}\n${COLOURS}`);
    await job.tick(1);
    await agent.write('src/theme.js', SCRIPT);
    await edit(agent, 'index.html', [
      ['<p id="today" class="muted"></p>\n', '<p id="today" class="muted"></p>\n        <button id="theme" type="button" class="quiet"></button>\n'],
      ['    <script type="module" src="./src/app.js"></script>\n', `    <script type="module" src="./src/app.js"></script>\n${START}`],
    ]);
    await job.tick(3);
    await agent.write('test/theme.test.js', TESTS);
    await agent.run('node', ['--test']);
    await job.commit('Add a dark theme', ['index.html', 'styles.css', 'src/theme.js', 'test/theme.test.js']);
    await job.tick(4);
    return {
      summary: "There is a dark theme, with a button at the top to switch. It starts with what your computer uses and remembers what you choose. Have a look at the colours, because that part is a matter of taste.",
      startHere: [{ path: 'styles.css', why: 'The dark colours are at the end' }, { path: 'src/theme.js', why: 'How the theme is chosen and remembered' }],
    };
  },
  async review(look) {
    const page = await look('index.html');
    if (!page?.includes('startTheme(')) return [];
    return [{ severity: 'advice', file: 'index.html', line: lineOf(page, 'startTheme(document'), claim: 'With the dark theme on, the page may flash white for a moment while it loads.',
      why: 'The theme is set by a module script, and those run after the page has been read. A short script in the head would set it earlier.' }];
  },
};
