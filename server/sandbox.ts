import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { Config } from './config.ts';

/**
 * Each agent runs as its own unprivileged system user.
 *
 * In Docker the server runs as root and starts every agent process (Claude Code, and git inside
 * the agent's folders) as a user that exists only for that agent. An agent can't read another
 * agent's working copies or Claude Code sessions, and none of them can read the server's files.
 * Outside Docker (local development) there is no switching: agents run as you.
 */

export type Identity = { uid: number; home: string; tmp?: string };

const FIRST_UID = 20000;
/** The throwaway user for setting up fetched code (see throwaway). Below every agent's uid. */
const PREP_UID = 19999;
/** Users for check runs (see checkUser): 19000 up to the prep user, one per check running at that moment. */
const FIRST_CHECK_UID = 19000;

export class Sandbox {
  readonly enabled: boolean;
  private cfg: Config;
  private known = new Set<number>();
  private checksRunning = new Set<number>();

  constructor(cfg: Config) {
    this.cfg = cfg;
    this.enabled = !!cfg.agentLauncher && !!cfg.agentHome && typeof process.getuid === 'function' && process.getuid() === 0;
  }

  /** The system user for an agent, created on first use. Null when not sandboxing. */
  identityFor(agent: { num: number }): Identity | null {
    if (!this.enabled || !agent.num) return null;
    const uid = FIRST_UID + agent.num;
    const name = `crew${agent.num}`;
    const homes = path.join(this.cfg.agentHome, '.claude', 'homes');
    const home = path.join(homes, name);
    if (!this.known.has(uid)) {
      ensureUser(name, uid, home);
      mkdirSync(homes, { recursive: true });
      chmodSync(homes, 0o711);
      // homes/ is root's, so the agent can't swap its home for a link; tmp/ is inside the agent's own home, so it can.
      // Both are changed through a handle opened without following links, never by path.
      giveDir(home, uid);
      // The agent's own temp folder (TMPDIR). Shared /tmp collides: tools that use a fixed name there
      // (Playwright's /tmp/pw-…) belong to whichever agent made them first, and refuse the others.
      giveDir(path.join(home, 'tmp'), uid);
      this.known.add(uid);
    }
    return { uid, home, tmp: path.join(home, 'tmp') };
  }

  /**
   * A system user no agent ever runs as, for running code the server fetched but doesn't trust (a skill's own setup
   * script). Its work folder is fresh, under root's temp folder, and owned by that user. Null when not sandboxing.
   */
  throwaway(work: string): Identity | null {
    if (!this.enabled) return null;
    ensureUser('crewprep', PREP_UID, work);
    giveDir(work, PREP_UID);
    return { uid: PREP_UID, home: work, tmp: work };
  }

  /**
   * A system user of its own for one check run, which runs a branch's code that may come from a remote agent or
   * anyone who can push. It is never an agent's user, so that code can't reach any agent's folders, home or
   * processes, and no two checks running at once share one. Its home is a fresh folder under root's temp folder.
   * release() stops everything it left running; the caller deletes the checkout. Null when not sandboxing.
   */
  checkUser(home: string): { identity: Identity; release: () => void } | null {
    if (!this.enabled) return null;
    let uid = FIRST_CHECK_UID;
    while (this.checksRunning.has(uid)) {
      uid++;
      if (uid >= PREP_UID) throw new Error('Too many checks are running at once. Try again when some have finished.');
    }
    this.checksRunning.add(uid);
    ensureUser(`crewcheck${uid - FIRST_CHECK_UID}`, uid, home);
    giveDir(home, uid);
    return {
      identity: { uid, home, tmp: home },
      release: () => {
        try {
          execFileSync('pkill', ['-KILL', '-u', String(uid)], { stdio: 'ignore', timeout: 20_000 });
        } catch {
          // pkill exits 1 when nothing was running.
        }
        this.checksRunning.delete(uid);
      },
    };
  }

  /**
   * Stops everything still running as an agent's user. Called once the agent has no run left, so nothing it started
   * outlives its run: a test runner killed part-way (stopped, timed out) leaves its browsers and dev servers behind,
   * because Playwright and similar tools start them in a process group of their own. Does nothing when not sandboxing.
   */
  stopProcesses(agent: { num: number }): Promise<void> {
    if (!this.enabled || !agent.num) return Promise.resolve();
    // pkill exits 1 when nothing was running; either way there is nothing more to do.
    return new Promise((resolve) => execFile('pkill', ['-KILL', '-u', String(FIRST_UID + agent.num)], { timeout: 20_000 }, () => resolve()));
  }

  /** Prefix that runs a command as the agent's user, with no extra groups. */
  as(identity: Identity): string[] {
    return ['setpriv', `--reuid=${identity.uid}`, `--regid=${identity.uid}`, '--clear-groups', '--'];
  }
}

/** Tools such as git and Node expect the user to have a passwd entry. */
function ensureUser(name: string, uid: number, home: string): void {
  if (readFileSync('/etc/passwd', 'utf8').split('\n').some((line) => line.startsWith(name + ':'))) return;
  appendFileSync('/etc/passwd', `${name}:x:${uid}:${uid}:Crewline agent:${home}:/bin/sh\n`);
  appendFileSync('/etc/group', `${name}:x:${uid}:\n`);
}

/**
 * Makes dir a real folder owned by uid, mode 700. Never follows a link: if something other than a folder sits at that
 * path (a link the user left there), it is removed and a folder made in its place. Root changes the folder through a
 * handle, so swapping the path afterwards changes nothing.
 */
export function giveDir(dir: string, uid: number): void {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      mkdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    let fd: number;
    try {
      fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ELOOP' && code !== 'ENOTDIR') throw err;
      // A link or a file: unlink removes the entry itself, never what a link points to.
      if (!lstatSync(dir).isDirectory()) unlinkSync(dir);
      continue;
    }
    try {
      if (!fstatSync(fd).isDirectory()) throw new Error(`${dir} is not a folder`);
      fchownSync(fd, uid, uid);
      fchmodSync(fd, 0o700);
      return;
    } finally {
      closeSync(fd);
    }
  }
  throw new Error(`Couldn't set up ${dir}: it keeps changing.`);
}
