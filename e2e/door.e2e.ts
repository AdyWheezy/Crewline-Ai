import { join } from 'node:path';
import { askBox, Crewline, expect, HEADLINE, test, TITLE } from './crewline.ts';

const ASK = 'Let people reorder tasks';

test('a second request opens its own job, and not the one before it', async ({ page, crewline: _ }) => {
  await page.getByRole('button', { name: HEADLINE }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  await askBox(page).fill(ASK);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /reorder/i })).toBeVisible();
});

test('the setup link fills in its code, and a folder that is not there leads to one that is', async ({ page, quiet }) => {
  const crewline = new Crewline(false);
  try {
    const link = await crewline.start('--team');
    await page.goto(link);
    await expect(page.getByLabel('Code')).toHaveValue(/^\w{4}-\w{4}/);
    expect(page.url(), 'the code is not left in the address').not.toContain('setup=');
    await page.getByRole('textbox', { name: 'Your name' }).fill('Robin');
    await page.getByRole('textbox', { name: 'Email' }).fill('robin@example.com');
    await page.getByLabel('Password').fill('a long enough password');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    // The way a newcomer goes: an engine can wait, a project can't.
    await page.getByRole('button', { name: 'Set it up' }).click();
    const later = page.getByRole('button', { name: /^(Add a project first|Go on)$/ });
    await expect(later).toBeVisible();
    await later.click();

    await page.getByRole('textbox', { name: 'Folder or address' }).fill(`"${join(crewline.data, 'nowhere')}"`);
    await page.getByRole('button', { name: 'Choose a folder' }).click();
    const picker = page.getByRole('dialog');
    await expect(picker.getByRole('alert')).toContainText("isn't there");
    await expect(picker.getByRole('button', { name: 'Use this folder' })).toBeEnabled();

    // The same link again says what happened to it, and lets the owner in another way.
    const late = await (await page.context().browser()!.newContext()).newPage();
    await late.goto(link);
    await expect(late.getByText('That setup link was used already')).toBeVisible();
    await expect(late.getByLabel('Password')).toBeVisible();
    await late.context().close();
    expect(quiet.filter((m) => !/40[14]/.test(m))).toEqual([]);
  } finally { await crewline.remove(); }
});

test('a stolen cookie alone gets nowhere, and the page that owns it goes on', async ({ page, crewline, browser }) => {
  const cookies = await page.context().cookies(), thief = await browser.newContext();
  await thief.addCookies(cookies);
  const at = (path: string) => thief.request.post(crewline.url + path, { data: {}, headers: { origin: crewline.url } });
  expect((await at('/api/system.doctor')).status()).toBe(401);
  const other = await thief.newPage();
  await other.goto(crewline.url);
  await expect(askBox(other)).toHaveCount(0);
  await expect(other.getByText(HEADLINE)).toHaveCount(0);
  // Browsers let any page open a socket anywhere, so that door has to hold by itself.
  const socket = (key: string | null): Promise<string> => other.evaluate(([url, k]) => new Promise<string>((done) => {
    const ws = new WebSocket(`${url!.replace('http', 'ws')}/live`, k ? ['crewline', `key.${k}`] : ['crewline']);
    ws.onmessage = () => { done('heard something'); ws.close(); };
    ws.onclose = ws.onerror = () => done('refused');
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello' }));
  }), [crewline.url, key] as const);
  expect(await socket(null)).toBe('refused');
  expect(await socket('guessed')).toBe('refused');
  await thief.close();

  // The right page keeps its sign-in through a reload, in a second tab, and when the server comes back.
  await page.reload();
  await expect(askBox(page)).toBeVisible();
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.getByRole('link', { name: 'All jobs' }).click({ modifiers: ['ControlOrMeta'] })]);
  await expect(tab.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
  await crewline.kill();
  await crewline.again();
  for (const p of [page, tab]) await expect(p.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.getByRole('button', { name: ASK }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(tab.getByRole('link', { name: /reorder/i }).first()).toBeVisible({ timeout: 30_000 });
});
