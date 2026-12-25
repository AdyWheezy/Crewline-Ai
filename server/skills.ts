import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCommand } from './checks.ts';
import { HttpError } from './store.ts';
import type { Config } from './config.ts';
import type { Agent, Skill, Store } from './store.ts';
import type { Sandbox } from './sandbox.ts';

/**
 * Skills: Claude Code skills (folders with a SKILL.md, like Impeccable for UI design) that agents can use. The owner
 * installs one from a GitHub repository; Crewline, not an agent, clones it at a pinned commit and keeps
 * only the skill's own files, in a skills-only plugin folder agents can read but not change. Hooks, subagents, MCP
 * servers and settings from the repository are never copied, so nothing runs on its own. Each agent uses only the
 * skills turned on for it, so a design skill can be swapped for another in one place.
 */

export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LIMITS = { files: 3000, bytes: 40 * 1024 * 1024, depth: 8 };
/** Not searched for skills: dependencies, and test folders, where skills are fixtures. */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'test', 'tests', '__tests__', 'fixtures', '__fixtures__']);

export type FoundSkill = { name: string; description: string; path: string; files: number; bytes: number; license: string };
export type SkillPreview = { sourceUrl: string; commit: string; skills: FoundSkill[] };
/** What a run needs to load a skill: its plugin folder, and any environment its scripts read. */
export type RunSkill = { name: string; dir: string; description: string; env: Record<string, string> };

/** Reads name, description and license from a SKILL.md's YAML front matter. */
export function frontMatter(text: string): { name: string; description: string; license: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out = { name: '', description: '', license: '' };
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(name|description|license):\s*(.*)$/);
    if (kv) out[kv[1] as keyof typeof out] = kv[2].trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
  }
  return out;
}

export class Skills {
  private cfg: Config;
  private store: Store;
  readonly root: string;

  private sandbox: Sandbox | null;

  constructor(cfg: Config, store: Store, sandbox: Sandbox | null = null) {
    this.cfg = cfg;
    this.store = store;
    this.sandbox = sandbox;
    this.root = path.resolve(cfg.workspaceDir, '_skills');
  }

  /** A GitHub repository address (optionally /tree/<ref>), or a local folder in tests. */
  source(input: string): { url: string; ref: string | null } {
    const raw = String(input ?? '').trim().replace(/\/+$/, '');
    const gh = raw.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([\w./-]+))?$/);
    if (gh) {
      const ref = gh[3] ?? null;
      if (ref && (ref.includes('..') || ref.startsWith('-'))) throw new HttpError(400, "That branch or tag name isn't allowed.");
      return { url: `https://github.com/${gh[1]}/${gh[2]}.git`, ref };
    }
    if (this.cfg.allowLocalRepos && path.isAbsolute(raw)) return { url: raw, ref: null };
    throw new HttpError(400, 'Use a GitHub repository address, like https://github.com/pbakaus/impeccable.');
  }

  /** Clones the repository (shallow, without credentials) into a temporary folder. */
  private async fetch(input: string): Promise<{ dir: string; url: string; commit: string }> {
    const { url, ref } = this.source(input);
    const dir = await mkdtemp(path.join(os.tmpdir(), 'crewline-skill-'));
    const env = { PATH: process.env.PATH, HOME: dir, GIT_TERMINAL_PROMPT: '0', SystemRoot: process.env.SystemRoot };
    const args = ['clone', '--quiet', '--depth', '1', '-c', 'core.hooksPath=' + path.join(dir, '.no-hooks'), ...(ref ? ['--branch', ref] : []), '--', url, path.join(dir, 'repo')];
    const clone = await runCommand('git', args, { cwd: dir, env, shell: false, timeoutMs: 120_000 });
    if (clone.exitCode !== 0) {
      await rm(dir, { recursive: true, force: true });
      throw new HttpError(400, `Couldn't fetch ${url}${ref ? ` at ${ref}` : ''}. Check the address is a public repository.`);
    }
    const head = await runCommand('git', ['rev-parse', 'HEAD'], { cwd: path.join(dir, 'repo'), env, shell: false, timeoutMs: 20_000 });
    return { dir, url, commit: head.output.trim() };
  }

  /** Every skill in a checkout: folders with a SKILL.md. Copies of one skill (builds for other tools) count once. */
  private async find(repo: string): Promise<(FoundSkill & { abs: string })[]> {
    const found: (FoundSkill & { abs: string })[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > LIMITS.depth) return;
      const entries = await readdir(dir, { withFileTypes: true });
      if (entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
        const meta = frontMatter(await readFile(path.join(dir, 'SKILL.md'), 'utf8'));
        const name = (meta.name || path.basename(dir)).toLowerCase();
        if (SKILL_NAME.test(name)) {
          const size = await measure(dir);
          found.push({ name, description: meta.description.slice(0, 1000), license: meta.license.slice(0, 100), path: path.relative(repo, dir).split(path.sep).join('/'), files: size.files, bytes: size.bytes, abs: dir });
        }
        return;
      }
      for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), depth + 1);
    };
    await walk(repo, 0);
    // The Claude Code copy first, then a top-level skills/ folder, then the shortest path.
    const rank = (p: string) => (p.startsWith('.claude/skills/') ? 0 : p.startsWith('skills/') ? 1 : 2);
    const best = new Map<string, FoundSkill & { abs: string }>();
    for (const k of found.sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length)) if (!best.has(k.name)) best.set(k.name, k);
    return [...best.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Looks at a repository without installing anything. */
  async preview(input: string): Promise<SkillPreview> {
    const { dir, url, commit } = await this.fetch(input);
    try {
      const skills = (await this.find(path.join(dir, 'repo'))).map(({ abs: _abs, ...k }) => k);
      if (!skills.length) throw new HttpError(400, `There is no skill (a folder with a SKILL.md) in ${url}.`);
      return { sourceUrl: url, commit, skills };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Installs (or updates) skills from a repository at its current commit. names: which ones; all when empty. */
  async install(userId: string, input: string, names: string[] = []): Promise<Skill[]> {
    const { dir, url, commit } = await this.fetch(input);
    try {
      const all = await this.find(path.join(dir, 'repo'));
      const chosen = names.length ? all.filter((k) => names.includes(k.name)) : all;
      if (!chosen.length) throw new HttpError(400, names.length ? `None of ${names.join(', ')} is in ${url}.` : `There is no skill in ${url}.`);
      const installed: Skill[] = [];
      for (const k of chosen) {
        if (k.files > LIMITS.files || k.bytes > LIMITS.bytes) throw new HttpError(400, `${k.name} is too big to install (${k.files} files, ${Math.round(k.bytes / 1048576)} MB).`);
        const before = await this.store.getSkill(k.name);
        if (before && before.sourceUrl !== url) throw new HttpError(409, `A skill called ${k.name} is already installed from ${before.sourceUrl}. Remove it first.`);
        const plugin = path.join(this.root, `${k.name}-${commit.slice(0, 12)}`);
        await rm(plugin, { recursive: true, force: true });
        await copySkill(k.abs, path.join(plugin, 'skills', k.name));
        await mkdir(path.join(plugin, '.claude-plugin'), { recursive: true });
        await writeFile(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: k.name, version: commit.slice(0, 12), description: k.description.slice(0, 300) }, null, 2) + '\n');
        await openUp(plugin);
        const note = await prepare(plugin, k.name, this.sandbox);
        await openUp(plugin);
        const skill = await this.store.putSkill({ name: k.name, description: k.description, sourceUrl: url, path: k.path, commit, files: k.files, bytes: k.bytes, license: k.license, dir: plugin, note, installedBy: userId });
        if (before && before.dir !== plugin) await rm(before.dir, { recursive: true, force: true }).catch(() => {});
        await this.store.audit(userId, before ? 'skill.updated' : 'skill.installed', '', `${k.name} from ${url} at ${commit.slice(0, 12)}`);
        installed.push(skill);
      }
      return installed;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async update(userId: string, name: string): Promise<Skill> {
    const skill = await this.store.getSkill(name);
    if (!skill) throw new HttpError(404, "That skill isn't installed.");
    const [updated] = await this.install(userId, skill.sourceUrl, [name]);
    return updated;
  }

  async remove(userId: string, name: string): Promise<void> {
    const skill = await this.store.getSkill(name);
    if (!skill) throw new HttpError(404, "That skill isn't installed.");
    await this.store.deleteSkill(name);
    await rm(skill.dir, { recursive: true, force: true }).catch(() => {});
    await this.store.audit(userId, 'skill.removed', '', name);
  }

  async setForAgent(userId: string, agent: Agent, names: string[]): Promise<void> {
    const installed = new Set((await this.store.skills()).map((k) => k.name));
    const unknown = names.filter((n) => !installed.has(n));
    if (unknown.length) throw new HttpError(400, `Not installed: ${unknown.join(', ')}.`);
    if (agent.isRemote && names.length) throw new HttpError(400, 'Remote agents use the skills on their own machine.');
    await this.store.setAgentSkills(agent.id, [...new Set(names)]);
    await this.store.audit(userId, 'agent.skills', agent.id, names.join(', ') || 'none');
  }

  /** Every agent uses the skill (or, turned off again, only the agents it is on for). */
  async setEveryone(userId: string, name: string, everyone: boolean): Promise<void> {
    if (!(await this.store.getSkill(name))) throw new HttpError(404, "That skill isn't installed.");
    await this.store.setSkillEveryone(name, everyone);
    await this.store.audit(userId, 'skill.everyone', name, everyone ? 'every agent' : 'chosen agents');
  }

  /** The skills a run loads for an agent, with any environment their scripts need. */
  async forAgent(agent: Agent, project: { skillsOff: string[] } | null = null): Promise<RunSkill[]> {
    if (agent.isRemote) return [];
    const out: RunSkill[] = [];
    for (const k of await this.store.skillsFor(agent.id, project?.skillsOff ?? [])) {
      const env: Record<string, string> = {};
      // Impeccable's launcher finds the engine Crewline downloaded and verified at install time, so agents never download it.
      if (await exists(path.join(k.dir, 'engine'))) env.IMPECCABLE_HOME = path.join(k.dir, 'engine');
      out.push({ name: k.name, dir: k.dir, description: k.description, env });
    }
    return out;
  }
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(() => true, () => false);
}

async function measure(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0, bytes = 0;
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) { files++; bytes += (await stat(p)).size; }
      if (files > LIMITS.files) return;
    }
  };
  await walk(dir);
  return { files, bytes };
}

/** Copies a skill folder: regular files and folders only (links are skipped), keeping files' execute bits. */
async function copySkill(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    const src = path.join(from, e.name), dst = path.join(to, e.name);
    const info = await lstat(src);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await copySkill(src, dst);
    else if (info.isFile()) await copyFile(src, dst);
  }
}

/** Everyone can read the plugin folder and run its scripts; only the server can change it. */
async function openUp(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  await chmod(dir, 0o755);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await openUp(p);
    else if (e.isFile()) { const mode = (await stat(p)).mode; await chmod(p, (mode & 0o111 ? 0o755 : 0o644)); }
  }
}

/**
 * Anything a skill needs before agents use it, fetched once by the server. Impeccable runs a small engine that its
 * launcher downloads on first use and checks against the checksums shipped with the skill: Crewline lets the launcher
 * do that now, into the plugin folder, so agents (who can't write there) find it ready and never download anything.
 * If it fails, the skill still works from its written guides. Returns a note for the Skills page.
 *
 * The launcher is the repository's own code, so it never runs as the server: it runs as a throwaway system user no
 * agent uses, in a fresh empty folder, and the server copies back only plain files (no links) once every process of
 * that user has been stopped. Without that separate user (outside Docker) it doesn't run at all.
 */
async function prepare(plugin: string, name: string, sandbox: Sandbox | null): Promise<string> {
  const launcher = path.join(plugin, 'skills', name, 'scripts', 'impeccable');
  if (!(await exists(launcher)) || !(await exists(path.join(plugin, 'skills', name, 'scripts', 'engine-checksums.txt')))) return '';
  if (!sandbox?.enabled) return 'Its engine is only fetched when Crewline runs in Docker; agents use its written guides here.';
  const work = await mkdtemp(path.join(os.tmpdir(), 'crewline-engine-'));
  try {
    const who = sandbox.throwaway(work);
    if (!who) return 'Its engine is only fetched when Crewline runs in Docker; agents use its written guides here.';
    const env = { PATH: process.env.PATH, HOME: work, IMPECCABLE_HOME: work, TMPDIR: work, DO_NOT_TRACK: '1', LANG: 'C.UTF-8' };
    const [cmd, ...prefix] = sandbox.as(who);
    const out = await runCommand(cmd, [...prefix, 'sh', launcher, 'engine-probe'], { cwd: work, env, shell: false, timeoutMs: 180_000 });
    // Nothing it started may still be running (and swapping files) while the server copies its results.
    await runCommand('pkill', ['-KILL', '-u', String(who.uid)], { cwd: '/', env: { PATH: process.env.PATH }, shell: false, timeoutMs: 20_000 }).catch(() => null);
    if (out.exitCode !== 0) return `Its engine couldn't be fetched, so agents use its written guides only. ${out.output.trim().split('\n').pop()?.slice(0, 200) ?? ''}`.trim();
    const size = await measure(work);
    if (size.files > LIMITS.files || size.bytes > LIMITS.bytes) return 'Its engine was too big to keep, so agents use its written guides only.';
    await copySkill(work, path.join(plugin, 'engine'));
    return `Engine ready (${out.output.trim().split('\n').pop()?.slice(0, 80) || 'verified'}).`;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}
