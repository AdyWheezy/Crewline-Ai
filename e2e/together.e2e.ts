import { askBox, bar, decide, expect, signIn, test } from './crewline.ts';

const ASK = 'Let people reorder tasks';

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('a small job', async ({ page, crewline }) => {
    await page.getByRole('button', { name: ASK }).tap();
    await page.getByRole('button', { name: 'Ask', exact: true }).tap();
    await page.getByRole('link', { name: /reorder/i }).first().tap();
    const review = bar(page).getByRole('button', { name: /^(Merge|Review it)$/ });
    await expect(review).toBeVisible({ timeout: 60_000 });
    if ((await review.innerText()) === 'Review it') await review.tap();
    expect(await page.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth), 'nothing sticks out sideways').toBeLessThanOrEqual(0);
    await decide(page, 'Merge');
    await expect(bar(page, 'Merge').getByRole('heading', { name: /^Merged into main/ })).toBeVisible();
    expect(crewline.git('log', '--format=%s', 'main')).toMatch(/reorder/i);
  });
});

test('a second browser follows along', async ({ page, crewline, browser }) => {
  const other = await (await browser.newContext()).newPage();
  await signIn(other, await crewline.link());
  await page.getByRole('button', { name: ASK }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await other.getByRole('link', { name: /reorder/i }).first().click();
  // Both look at the same decision. One takes it, and it goes away for the other.
  for (const p of [page, other]) await expect(bar(p).getByRole('button', { name: /^(Merge|Review it)$/ })).toBeVisible({ timeout: 60_000 });
  const look = bar(page).getByRole('button', { name: 'Review it' });
  if (await look.count()) await look.click();
  await decide(page, 'Merge');
  await expect(bar(other)).toHaveCount(0);
  await other.getByRole('tab', { name: /^Review/ }).click();
  await expect(bar(other, 'Merge').getByRole('heading', { name: /^Merged into main/ })).toBeVisible();
  await other.context().close();
});

test.describe('in a team', () => {
  test.use({ args: ['--team'] });
  test('a viewer sees everything and can change nothing', async ({ page, crewline, browser }) => {
    const post = (p: typeof page, name: string, data: object) => p.request.post(`${crewline.url}/api/${name}`, { data, headers: { origin: crewline.url } });
    const { url } = (await (await post(page, 'member.invite', { role: 'viewer', label: 'Sam' })).json()) as { url: string };
    const viewer = await (await browser.newContext()).newPage();
    await viewer.goto(url);
    await viewer.getByRole('textbox', { name: 'Your name' }).fill('Sam');
    await viewer.getByRole('textbox', { name: 'Email' }).fill('sam@example.com');
    await viewer.getByLabel('Password').fill('a long enough password');
    await viewer.getByRole('button', { name: 'Join' }).click();
    await expect(viewer.getByRole('link', { name: 'Jobs' })).toBeVisible();

    await page.getByRole('button', { name: ASK }).click();
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(bar(page).getByRole('button', { name: /^(Merge|Review it)$/ })).toBeVisible({ timeout: 60_000 });

    await viewer.getByRole('link', { name: /reorder/i }).first().click();
    await expect(bar(viewer, 'Waiting')).toContainText('This waits for');
    await expect(viewer.getByRole('button', { name: /^(Merge|Ask for changes|Review it)$/ })).toHaveCount(0);
    await expect(askBox(viewer)).toHaveCount(0);

    // And the server holds the same line, whatever a page shows.
    const refused = await post(viewer, 'decision.answer', { id: 'dec_1', version: 1, option: 'merge' });
    expect(refused.status()).toBe(403);
    await viewer.context().close();
  });
});
