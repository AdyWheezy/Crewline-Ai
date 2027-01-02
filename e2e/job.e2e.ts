import type { Page } from '@playwright/test';
import { askBox, bar, decide, expect, expectAllMerged, HEADLINE, test, TITLE, WORK } from './crewline.ts';

/** What is on the main branch in the end, asked of git and not of the page. */
function onMain(crewline: { git(...args: string[]): string }): void {
  const files = crewline.git('ls-tree', '-r', '--name-only', 'main').split('\n');
  expect(files).toEqual(expect.arrayContaining(['src/due.js', 'test/due-view.test.js']));
  expect(crewline.git('status', '--porcelain')).toBe('');
}

test('a whole job with the mouse', async ({ page, crewline }) => {
  await page.getByRole('button', { name: HEADLINE }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();

  await bar(page).getByRole('button', { name: 'Read the plan' }).click();
  await expect(page.getByRole('textbox', { name: /^Name of task/ })).toHaveCount(3);
  // Changing your mind about the plan and back again.
  await bar(page).getByRole('button', { name: 'Ask for changes' }).click();
  await bar(page, 'Ask for changes').getByRole('button', { name: 'Not now' }).click();
  await decide(page, 'Start');

  // The first task is small and proved, so it merges by itself. The third asks something.
  await bar(page).getByRole('button', { name: /^In words/ }).click(WORK);
  await review(page);
  await expect(page.getByRole('region', { name: 'What you asked for' }).getByText('Shown', { exact: true }).first()).toBeVisible();

  await page.getByRole('tab', { name: /^Changes/ }).click();
  await expect(page.getByRole('complementary', { name: 'The job' }).locator('[data-diff-type], diffs-container').first()).toBeVisible();
  await page.getByRole('tab', { name: /^Review/ }).click();
  await decide(page, 'Merge');
  await review(page);
  await decide(page, 'Merge');

  await expectAllMerged(page, 3);
  onMain(crewline);
  await page.getByRole('link', { name: 'History' }).click();
  await expect(page.getByText('Show due dates on the page').first()).toBeVisible();
});

test('a whole job with only the keyboard', async ({ page, crewline }) => {
  const keys = page.keyboard;
  await keys.press('c');
  await expect(askBox(page)).toBeFocused();
  await keys.type(HEADLINE);
  await keys.press('Control+Enter');
  await expect(bar(page).getByRole('button', { name: 'Read the plan' })).toBeVisible();
  // Letters are shortcuts only while nobody is writing.
  await keys.press('Escape');
  await keys.press('n');
  await keys.press('2');
  await tabTo(page, /^Start$/);
  await decide(page, 'Start', () => keys.press('Enter'));

  await expect(bar(page).getByRole('button', { name: /^In words/ })).toBeVisible(WORK);
  await tabTo(page, /^In words/);
  await keys.press('Enter');

  for (let left = 2; left > 0; left--) {
    await expect(async () => {
      await keys.press('n');
      await keys.press('m');
      await expect(bar(page).getByRole('button', { name: 'Merge', exact: true })).toBeFocused({ timeout: 3000 });
    }).toPass(WORK);
    await decide(page, 'Merge', () => keys.press('Enter'));
  }
  await keys.press('2');
  await expect(page.getByRole('region', { name: 'Tasks' }).getByRole('button', { name: 'Merged', exact: true })).toHaveCount(3, WORK);
  onMain(crewline);
});

test('a reload and a dead server in the middle lose nothing', async ({ page, crewline }) => {
  await page.getByRole('button', { name: HEADLINE }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await bar(page).getByRole('button', { name: 'Read the plan' }).click();
  await page.reload();
  await decide(page, 'Start');
  await expect(page.getByRole('tab', { name: /^Changes/ })).toBeVisible();

  await crewline.kill();
  await expect(page.getByText(/reach|connect/i).first()).toBeVisible();
  await crewline.again();

  // The same page, without a reload or a new sign-in.
  await bar(page).getByRole('button', { name: /^In words/ }).click(WORK);
  for (let left = 2; left > 0; left--) { await review(page); await decide(page, 'Merge'); }
  await expectAllMerged(page, 3);
  onMain(crewline);
});

/** Waits until something is ready to merge, and opens what shows that it works. */
async function review(page: Page): Promise<void> {
  const ready = bar(page).getByRole('button', { name: /^(Merge|Review it)$/ }), another = page.getByRole('button', { name: /more things? here needs? you/ });
  await expect(async () => {
    if (!(await ready.count()) && (await another.count())) await another.first().click({ timeout: 1000 });
    await expect(ready).toBeVisible({ timeout: 1000 });
  }).toPass(WORK);
  if ((await ready.innerText()) === 'Review it') await ready.click();
  await expect(bar(page).getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
}
/** Presses Tab until the button with this name has the focus. */
async function tabTo(page: Page, name: RegExp): Promise<void> {
  const target = bar(page).getByRole('button', { name });
  await expect(target).toBeVisible();
  for (let i = 0; i < 250; i++) {
    if (await target.evaluate((el) => el.matches(':focus'))) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${name}.`);
}
