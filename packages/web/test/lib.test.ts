import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { firstLine, list, money, short } from '../src/lib/format.ts';
import { Keys, nameOf } from '../src/lib/keys.ts';
import { plain, safeUrl } from '../src/lib/markdown.ts';
import { best, score } from '../src/lib/match.ts';
import { age, ago, moment, span } from '../src/lib/time.ts';
import { tabTitle } from '../src/lib/title.ts';
import { readLink } from '../src/features/shell/link.ts';
import { asJobTab, placeOf, to } from '../src/routes.ts';

test('times', () => {
  const noon = new Date(2026, 5, 10, 12, 0).getTime(), before = (ms: number) => new Date(noon - ms).toISOString(), H = 3_600_000;
  assert.deepEqual([span(40_000), span(12 * 60_000), span(64 * 60_000), span(75 * H)], ['40s', '12m', '1h 04m', '3d']);
  assert.deepEqual([age(before(-5000), noon), age(before(3 * H), noon), age(before(50 * H), noon)], ['now', '3h', '2d']);
  assert.deepEqual([ago(before(61_000), noon), ago(before(2 * H), noon), ago(before(20 * H), noon), ago(before(72 * H), noon)], ['1 minute ago', '2 hours ago', 'yesterday', '3 days ago']);
  assert.equal(moment(before(13 * H), noon), 'Yesterday');
});

test('numbers and words', () => {
  assert.deepEqual([short(940), short(12_400), short(1000), short(3_140_000)], ['940', '12.4k', '1k', '3.1M']);
  assert.deepEqual([money(null), money(0), money(0.004), money(1.5)], ['Cost not reported', '$0.00', 'under $0.01', '$1.50']);
  assert.equal(list(['a', 'b', 'c']), 'a, b and c');
  assert.equal(firstLine('One two three four\nsecond', 12), 'One two…');
  assert.equal(tabTitle('Now', 2), '(2) Now - Crewline');
});

test('links in an agent’s words open pages and nothing else', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/local', 'JaVaScRiPt:1']) assert.equal(safeUrl(bad), null);
  assert.equal(safeUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(plain('a &lt;b&gt; &amp; &#39;c&#39; &#x27; &nope;'), "a <b> & 'c' ' &nope;");
});

test('finding by words', () => {
  assert.equal(score('xyz', 'Fix tax rounding'), 0);
  assert.ok(score('tax', 'Tax rounding') > score('tax', 'Fix tax rounding'));
  assert.ok(score('round', 'Fix rounding') > score('ound', 'Fix rounding'));
  assert.ok(score('cafe', 'Café menu') > 0);
  assert.deepEqual(best('fix rou', ['Round corners', 'Fix tax rounding', 'Fix login'], (x) => x, 5), ['Fix tax rounding']);
});

test('keys', () => {
  const press = (key: string, more = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...more });
  assert.deepEqual([nameOf(press('k', { metaKey: true })), nameOf(press('?', { shiftKey: true })), nameOf(press('J', { shiftKey: true })), nameOf(press('Shift')), nameOf(press('a', { altKey: true }))], ['mod+k', '?', 'shift+j', null, null]);
  const keys = new Keys(), log: string[] = [], e = {} as KeyboardEvent, on = (name: string) => () => { log.push(name); };
  const top = keys.add(() => ({ j: on('page j'), r: () => { log.push('pass'); return false; } }));
  keys.add(() => ({ j: on('j'), r: on('r'), 'g j': on('g j'), 'mod+k': on('menu') }), true);
  keys.press('g', e, false, 0); keys.press('j', e, false, 500);
  keys.press('g', e, false, 0); keys.press('j', e, false, 5000);
  keys.press('r', e, false);
  assert.equal(keys.press('j', e, true), false, 'typing');
  assert.equal(keys.press('mod+k', e, true), true);
  top(); keys.press('j', e, false);
  keys.single = false;
  assert.equal(keys.press('j', e, false), false);
  assert.deepEqual(log, ['g j', 'page j', 'pass', 'r', 'menu', 'j']);
});

test('addresses', () => {
  assert.equal(to.job('job_1', 'changes', { file: 'a b.ts', run: null }), '/job/job_1/changes?file=a+b.ts');
  assert.equal(to.jobs({ state: 'done', q: '' }), '/jobs?state=done');
  assert.deepEqual([placeOf('/'), placeOf('/job/x'), placeOf('/p/prj_1'), placeOf('/map'), placeOf('/needs'), placeOf('/crew/agt_1'), placeOf('/settings')], ['now', 'now', 'now', 'map', 'needs', 'crew', null]);
  assert.equal(asJobTab('nope'), null);
});

test('every text colour can be read on every surface, in both themes', () => {
  const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  const themes = [...css.matchAll(/color-scheme: (?:light|dark);([^}]+)\}/g)].map((m) => Object.fromEntries([...m[1]!.matchAll(/--([\w-]+): (#[\da-f]{6})/g)].map((x) => [x[1]!, x[2]!])));
  assert.equal(themes.length, 3);
  assert.deepEqual(themes[1], themes[2], 'dark by choice and dark by system are the same');
  const light = (hex: string): number => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const ratio = (a: string, b: string): number => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
  for (const t of themes) {
    for (const text of ['ink', 'ink-2', 'ink-3', 'link', 'pass', 'fail', 'you-text']) for (const on of ['field', 'sheet', 'raised', 'sunk']) assert.ok(ratio(t[text]!, t[on]!) >= 4.5, `${text} on ${on}: ${ratio(t[text]!, t[on]!).toFixed(2)}`);
    for (const [text, on] of [['you-ink', 'you'], ['act-ink', 'act'], ['pass', 'pass-wash'], ['fail', 'fail-wash'], ['ink-2', 'hover'], ['ink', 'you-wash'], ['you-text', 'you-wash'], ['ink-3', 'hover']]) assert.ok(ratio(t[text!]!, t[on!]!) >= 4.5, `${text} on ${on}: ${ratio(t[text!]!, t[on!]!).toFixed(2)}`);
    for (const on of ['field', 'sheet']) assert.ok(ratio(t['line-strong']!, t[on]!) >= 3);
  }
});

test('every link the server prints is understood', () => {
  assert.deepEqual(readLink('#setup=AB2C-9XYZ'), { kind: 'setup', secret: 'AB2C-9XYZ' });
  assert.deepEqual(readLink('#link=a_b-c'), { kind: 'link', secret: 'a_b-c' });
  assert.deepEqual(readLink('#join=abc'), { kind: 'join', secret: 'abc' });
  for (const no of ['', '#', '#main', '#setup=', '#other=abc', '#link=a b']) assert.equal(readLink(no), null);
});
