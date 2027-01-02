import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

/** The program people get, not the source. CREWLINE_BIN points at another one, such as an installed package. */
const BIN = resolve(process.env.CREWLINE_BIN ?? join(import.meta.dirname, '..', 'packages', 'crewline', 'bin', 'crewline.cjs'));

/** One Crewline with its own folder and port: the demo, or an empty one. */
export class Crewline {
  readonly data = mkdtempSync(join(tmpdir(), 'crewline e2e '));
  readonly project = join(this.data, 'demo-project');
  url = '';
  #child: ChildProcess | null = null;
  #args: string[] = [];
  #demo: boolean;
  constructor(demo = true) { this.#demo = demo; }

  /** Returns the link it prints: one that signs in once, or one that sets up a server nobody owns yet. */
  async start(...args: string[]): Promise<string> {
    this.#args = args;
    const out = await this.#run([...(this.#demo ? ['demo', '--speed', '1000'] : ['start']), '--no-open', '--port', this.url ? new URL(this.url).port : '0', '--data', this.data, ...args], /Ctrl\+C/);
    this.url = /Running at (\S+)/.exec(out)![1]!;
    return linkIn(out);
  }
  async link(): Promise<string> { return linkIn(await this.#run(['link', ...(this.#demo ? ['--demo'] : []), '--data', this.data])); }
  /** Ends it without warning, the way a crash or a power cut would. */
  async kill(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise((done) => child.once('exit', done));
    child.kill('SIGKILL');
    await gone;
  }
  again(): Promise<string> { return this.start(...this.#args); }
  git(...args: string[]): string { return execFileSync('git', args, { cwd: this.project, encoding: 'utf8', windowsHide: true }).trim(); }
  async remove(): Promise<void> {
    await this.kill();
    // A check that was running when its server was killed holds on to its folder until it is done.
    try { rmSync(this.data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch (err) { console.warn(`Left ${this.data} behind: ${String(err)}`); }
  }

  #run(args: string[], until?: RegExp): Promise<string> {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, CI: '1' }, windowsHide: true });
    if (until) this.#child = child;
    let out = '';
    return new Promise((done, fail) => {
      const late = setTimeout(() => fail(new Error(`It took too long to start. It said:\n${out}`)), 60_000);
      const hear = (d: Buffer): void => { out += d; if (until?.test(out)) { clearTimeout(late); done(out); } };
      child.stdout.on('data', hear); child.stderr.on('data', hear);
      child.on('close', (code) => { clearTimeout(late); if (until) fail(new Error(`It ended with ${code}. It said:\n${out}`)); else done(out); });
    });
  }
}
function linkIn(out: string): string {
  const link = /http\S+\/#(link|setup)=\S+/.exec(out)?.[0];
  if (!link) throw new Error(`There is no sign-in link in:\n${out}`);
  return link;
}

export const HEADLINE = 'Add due dates to tasks and fix the failing test', TITLE = 'Due dates, and a fix for the failing test';

/** `crewline` is running and `page` is signed in. Anything the page complains about fails the test. */
export const test = base.extend<{ args: string[]; crewline: Crewline; quiet: string[] }>({
  args: [[], { option: true }],
  crewline: async ({ args, page, quiet }, use) => {
    const crewline = new Crewline();
    try {
      const link = await crewline.start(...args);
      await signIn(page, link);
      await use(crewline);
      expect(quiet, 'the page should have nothing to complain about').toEqual([]);
    } finally { await crewline.remove(); }
  },
  quiet: async ({ page }, use) => {
    const said: string[] = [];
    page.on('pageerror', (err) => said.push(String(err)));
    page.on('console', (m) => { if (m.type() === 'error' && !/ERR_CONNECTION|WebSocket/.test(m.text())) said.push(m.text()); });
    await use(said);
  },
});
export { expect };

export async function signIn(page: Page, link: string): Promise<void> {
  await page.goto(link);
  const later = page.getByRole('button', { name: 'Not now' }), box = askBox(page);
  await expect(later.or(box)).toBeVisible();
  // On a team server a link is for somebody who lost their password, so it offers a new one first.
  if (await later.isVisible()) { await later.click(); await expect(box).toBeVisible(); }
}
export const askBox = (page: Page) => page.getByRole('textbox', { name: 'What do you want done in Todo app?' });
export const bar = (page: Page, name = 'Decide') => page.getByRole('region', { name, exact: true });

/**
 * Answers what is being decided with the button of this name, and waits until that decision is gone. For a moment after it appears
 * the button does nothing, so that a double click can't decide something nobody read. So this tries until it took.
 */
export async function decide(page: Page, name: string, press = (): Promise<void> => bar(page).getByRole('button', { name, exact: true }).click({ timeout: 2000 })): Promise<void> {
  const title = bar(page).getByRole('heading', { level: 2 }), before = await title.innerText(), gone = title.filter({ hasText: before });
  await expect(async () => {
    if (await gone.count()) await press();
    await expect(gone).toHaveCount(0, { timeout: 3000 });
  }).toPass({ timeout: 45_000 });
}
/** Every task of the job, as the plan shows them. */
export async function expectAllMerged(page: Page, tasks: number): Promise<void> {
  await page.getByRole('tab', { name: /^Plan/ }).click();
  await expect(page.getByRole('region', { name: 'Tasks' }).getByRole('button', { name: 'Merged', exact: true })).toHaveCount(tasks, WORK);
}
/** Asks the server directly, as this page: its cookie and the key that only its own address can read. */
export async function post(page: Page, name: string, data: object) {
  const key = await page.evaluate(() => localStorage.getItem('crewline.key') ?? '');
  return page.request.post(new URL(`/api/${name}`, page.url()).href, { data, headers: { origin: new URL(page.url()).origin, 'crewline-key': key } });
}
/** For whatever agents and checks have to finish first. How long that takes depends on how busy the computer is, so it says nothing about the page. */
export const WORK = { timeout: 150_000 };
