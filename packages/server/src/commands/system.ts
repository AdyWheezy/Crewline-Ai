import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, constants, statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Doctor, Engine } from '@crewline/protocol';
import { Refused, type Handlers, type Services } from '../ports.ts';
import { UpdateProblem } from '../updates.ts';
import { actor, given, settings } from './shared.ts';

type Item = Doctor['items'][number];
const REACH: Record<Services['config']['isolation'], Pick<Item, 'state' | 'detail' | 'fix'>> = {
  local: { state: 'warning', detail: 'Agents run as you, and can reach everything your account can.', fix: 'Fine for your own code while you watch. For unattended work, run Crewline in a container.' },
  user: { state: 'ok', detail: 'Agents run as a separate user with their own folder.', fix: null },
  container: { state: 'ok', detail: 'Agents run inside a container.', fix: null },
};
const gitVersion = (): Promise<string | null> => new Promise((done) => { execFile('git', ['--version'], { timeout: 5000, windowsHide: true }, (err, out) => done(err ? null : out.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? null)); });
const older = (a: string, b: string): boolean => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < y.length; i++) if ((x[i] ?? 0) !== y[i]) return (x[i] ?? 0) < y[i]!; return false; };

export async function examine({ config, store }: Pick<Services, 'config' | 'store'>): Promise<Doctor> {
  const items: Item[] = [];
  const add = (id: string, label: string, state: Item['state'], detail: string, fix: string | null = null): void => { items.push({ id, label, state, detail, fix }); };

  const node = process.versions.node;
  add('node', 'Node', older(node, '24.15.0') ? 'problem' : 'ok', `Version ${node}`, older(node, '24.15.0') ? 'Install Node 24.15 or newer from nodejs.org.' : null);
  const git = await gitVersion();
  // Older ones can't combine work safely without a checkout.
  if (!git) add('git', 'Git', 'problem', 'Not found', 'Install Git from git-scm.com, then start Crewline again.');
  else add('git', 'Git', older(git, '2.45') ? 'problem' : 'ok', `Version ${git}`, older(git, '2.45') ? 'Update Git to 2.45 or newer.' : null);

  // Before the first start the folder isn't there yet, so the question is whether it could be made.
  let at = config.dataDir;
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  try {
    await access(at, constants.W_OK);
    const disk = await statfs(at), free = (disk.bavail * disk.bsize) / 2 ** 30;
    add('data', 'Data folder', free < 1 ? 'problem' : free < 5 ? 'warning' : 'ok', `${config.dataDir}, ${free.toFixed(free < 10 ? 1 : 0)} GB free`, free < 5 ? 'Free up some space. Every agent works in its own copy of the repository.' : null);
  } catch { add('data', 'Data folder', 'problem', `Can't write to ${config.dataDir}`, 'Check who owns the folder, or choose another with --data.'); }

  const engines = store.list('engine').filter((e) => e.enabled && (e.engine === 'demo') === config.demo);
  const ready = engines.filter(isReady);
  if (!config.demo) add('engine', 'An agent to work with', ready.length ? 'ok' : 'problem', ready.length ? `Ready: ${ready.map((e) => e.label).join(', ')}` : 'None is installed and signed in yet', ready.length ? null : 'Install one of the engines below and sign in to it.');
  for (const e of engines) {
    const p = e.probe, first = p?.problems[0];
    if (!p) add(`engine-${e.id}`, e.label, 'warning', 'Not looked at yet');
    else if (!p.installed) add(`engine-${e.id}`, e.label, 'warning', 'Not installed', e.setup.install);
    else if (p.auth === 'signed-out') add(`engine-${e.id}`, e.label, 'warning', `Version ${p.version ?? 'unknown'}, not signed in`, e.setup.signIn ?? null);
    else add(`engine-${e.id}`, e.label, first || p.versionOk === false ? 'warning' : 'ok', first?.message ?? (p.versionOk === false ? `Version ${p.version} hasn't been tested with this Crewline` : `Version ${p.version ?? 'unknown'}, ready`), first?.fix ?? null);
  }
  add('isolation', 'What agents can reach', REACH[config.isolation].state, REACH[config.isolation].detail, REACH[config.isolation].fix);
  return { ok: !items.some((i) => i.state === 'problem'), items };
}
export const isReady = (e: Engine): boolean => e.enabled && !!e.probe?.installed && e.probe.auth !== 'signed-out';

export const system: Handlers = {
  'system.doctor': (s) => examine(s),
  'system.updates': (s) => s.updates.status(),
  'system.checkUpdates': (s) => s.updates.check(),
  'system.update'(s, { commit }, by) {
    try {
      const status = s.updates.begin(commit);
      s.store.commit({ type: 'system.updated', text: `Started an update of Crewline to ${commit.slice(0, 7)}`, actor: actor(by) }, () => null);
      return status;
    } catch (err) { if (err instanceof UpdateProblem) throw new Refused(409, err.message); throw err; }
  },
  'settings.save'(s, patch, by) {
    const was = settings(s.store);
    const now = s.store.commit({ type: 'settings.changed', text: 'Changed the settings', actor: actor(by) }, (w) => w.set('settings', was, given(patch)));
    s.supervisor.wake();
    return now;
  },
};
