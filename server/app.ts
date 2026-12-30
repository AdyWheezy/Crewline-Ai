import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import type { Config } from './config.ts';
import { CHECKIN_EVERY, migrate, openDb, seed } from './db.ts';
import type { Db } from './db.ts';
import {
  RateLimiter, SESSION_COOKIE, createSession, deleteSession, hashPassword, hashToken, newId, newToken,
  liveSessions, pruneSessions, userForToken, verifyPassword,
} from './auth.ts';
import type { User } from './auth.ts';
import { Git } from './git.ts';
import { Hub } from './hub.ts';
import { ClaudeRunner, SimulatedRunner } from './runners.ts';
import { Runtime } from './runtime.ts';
import { Secrets } from './secrets.ts';
import { Sandbox } from './sandbox.ts';
import { Ops } from './ops.ts';
import { hashAgentToken, newAgentToken, registerMcp } from './mcp.ts';
import { permissionsOf } from './rbac.ts';
import type { Permission } from './rbac.ts';
import { HttpError, Store } from './store.ts';
import { Workflow } from './workflow.ts';
import { checkInput } from './checks.ts';

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

type Body = Record<string, unknown>;
const brotli = promisify(zlib.brotliCompress), gzip = promisify(zlib.gzip);
/** The compression a browser said it takes: Brotli where it can, gzip otherwise. */
function encodingFor(req: FastifyRequest): 'br' | 'gzip' | null {
  const accepts = String(req.headers['accept-encoding'] ?? '');
  return /\bbr\b/.test(accepts) ? 'br' : /\bgzip\b/.test(accepts) ? 'gzip' : null;
}

/** One of the page's own files, held in memory with its compressed forms. */
interface Asset { body: Buffer; version: string; type: string; mtime: number; packed: Partial<Record<'br' | 'gzip', Promise<Buffer>>> }
const ASSETS: Record<string, string> = { 'app.js': 'text/javascript; charset=utf-8', 'app.css': 'text/css; charset=utf-8' };
const assets = new Map<string, Asset>();
/** Reads a file of the page once, and again only if it changed on disk. */
function asset(file: string): Asset {
  const full = path.join(PUBLIC_DIR, file), mtime = statSync(full).mtimeMs;
  let a = assets.get(file);
  if (!a || a.mtime !== mtime) {
    const body = readFileSync(full);
    a = { body, version: createHash('sha256').update(body).digest('hex').slice(0, 12), type: ASSETS[file], mtime, packed: {} };
    assets.set(file, a);
  }
  return a;
}

/** Compresses the page's files ahead of time. The best compression takes a second, which the first visitor would otherwise wait for. */
export async function warmAssets(): Promise<void> {
  for (const file of Object.keys(ASSETS)) {
    const a = asset(file);
    await (a.packed.br ??= brotli(a.body));
    await (a.packed.gzip ??= gzip(a.body, { level: 9 }));
  }
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const publicUser = (u: User) => ({ id: u.id, name: u.name, color: u.color, role: u.role });

export type App = { app: FastifyInstance; db: Db; runtime: Runtime; ops: Ops; close: () => Promise<void> };

export async function buildApp(cfg: Config): Promise<App> {
  const db = await openDb(cfg);
  await migrate(db);
  await seed(db);
  await pruneSessions(db);

  const hub = new Hub();
  // Open tabs stop getting updates within a minute of their session expiring or being removed.
  const recheckTabs = setInterval(() => hub.recheck((hashes) => liveSessions(db, hashes)).catch(() => {}), 60_000);
  recheckTabs.unref();
  const store = new Store(db, hub);
  const git = new Git(cfg, new Sandbox(cfg));
  const runner = cfg.agentMode === 'claude' ? new ClaudeRunner(cfg) : new SimulatedRunner(cfg.agentSpeed);
  const secrets = new Secrets(db, cfg);
  const runtime = new Runtime(cfg, store, git, runner, secrets);
  const ops = new Ops(db, store, secrets, runtime);
  runtime.ops = ops;
  const workflow = new Workflow(store, runtime, git);
  const loginLimiter = new RateLimiter(10, 10 * 60_000);
  /** Slows guessing against one account, whatever address the guesses come from. */
  const accountLimiter = new RateLimiter(10, 10 * 60_000);
  /** Checked when an email has no account, so a failed sign-in takes the same time either way. */
  const dummyHash = await hashPassword(newToken());

  const app = Fastify({ logger: cfg.log, trustProxy: cfg.trustProxy, bodyLimit: 64 * 1024 });
  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  // The page asks for its script and styles by content hash, so a deploy can never leave an old script
  // running against a new server. That also lets a browser keep them for good: a new version has a new
  // address. Asked for without the current hash, they are checked on every load instead.
  for (const file of Object.keys(ASSETS)) {
    app.get('/' + file, async (req, reply) => {
      const a = asset(file), current = (req.query as { v?: string }).v === a.version, tag = `"${a.version}"`;
      reply.header('cache-control', current ? 'public, max-age=31536000, immutable' : 'no-cache').header('etag', tag).header('vary', 'accept-encoding');
      if (req.headers['if-none-match'] === tag) return reply.code(304).send();
      const enc = encodingFor(req);
      if (!enc) return reply.type(a.type).send(a.body);
      a.packed[enc] ??= enc === 'br' ? brotli(a.body) : gzip(a.body, { level: 9 });
      return reply.type(a.type).header('content-encoding', enc).send(await a.packed[enc]);
    });
  }
  await app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    index: false,
    // Fonts never change under the same name; anything else is checked on every load.
    setHeaders: (reply, file) => { reply.header('cache-control', /[\\/]fonts[\\/]/.test(file) ? 'public, max-age=2592000' : 'no-cache'); },
  });
  // Large answers (the workspace on open, above all) go out compressed.
  app.addHook('onSend', async (req, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < 2048 || !req.url.startsWith('/api/') || reply.hasHeader('content-encoding')) return payload;
    const enc = encodingFor(req);
    if (!enc) return payload;
    reply.header('content-encoding', enc).header('vary', 'accept-encoding').removeHeader('content-length');
    return enc === 'br' ? brotli(payload, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : gzip(payload);
  });
  const indexSource = readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  // Someone with a session needs the workspace, so the browser is told to ask for it straight away, while
  // the script is still on its way. The script's own request then picks up that answer.
  const EARLY = '<link rel="preload" as="fetch" href="/api/state" crossorigin>\n  ';
  const sendIndex = async (req: FastifyRequest, reply: FastifyReply) =>
    reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').send(indexSource
      .replace('<link rel="stylesheet"', (tag) => (req.cookies[SESSION_COOKIE] ? EARLY : '') + tag)
      .replace('href="/app.css"', `href="/app.css?v=${asset('app.css').version}"`)
      .replace('src="/app.js"', `src="/app.js?v=${asset('app.js').version}"`));
  app.get('/', sendIndex);
  app.get('/index.html', sendIndex);

  /** Requests from another site are refused, so a page elsewhere can't act as a signed-in user. */
  const sameOrigin = (req: FastifyRequest): boolean => {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (cfg.allowedOrigins.includes(origin)) return true;
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return false;
    }
    if (host === req.headers.host) return true;
    return cfg.trustProxy && host === req.headers['x-forwarded-host'];
  };

  app.decorateRequest('user', null);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
  });

  app.addHook('preHandler', async (req, reply) => {
    // The route the router matched, never the raw URL: the router decodes the path (/%61pi/… is /api/…) and accepts
    // absolute-form URLs (GET http://host/api/…), so a check on the raw text could be stepped around.
    const url = req.routeOptions.url ?? '';
    if (!url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) {
      return reply.code(403).send({ error: 'This request came from another site and was blocked.' });
    }
    req.user = await userForToken(db, req.cookies[SESSION_COOKIE]);
    const open = url.startsWith('/api/auth/') || url === '/api/health';
    if (!open && !req.user) return reply.code(401).send({ error: 'Sign in to continue.' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: "That request couldn't be read." });
    req.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong on the server. Try again.' });
  });

  const setSession = async (reply: { setCookie: Function }, req: FastifyRequest, userId: string) => {
    const token = await createSession(db, userId, cfg.sessionDays);
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: cfg.cookieSecure || req.protocol === 'https',
      maxAge: cfg.sessionDays * 86400,
    });
  };
  const userCount = async (): Promise<number> => (await db.query<{ n: number }>('select count(*)::int as n from users'))[0].n;

  // ---------- health and sign-in ----------

  app.get('/api/health', async () => {
    await db.query('select 1');
    return { ok: true };
  });

  app.get('/api/auth/status', async (req) => ({
    setup: (await userCount()) === 0,
    user: req.user ? publicUser(req.user) : null,
  }));

  app.post('/api/auth/register', async (req, reply) => {
    if (!loginLimiter.allow('register:' + req.ip)) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
    const body = (req.body ?? {}) as Body;
    const name = str(body.name, 60);
    const email = str(body.email, 200).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!name) throw new HttpError(400, 'Enter your name.');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
    // Crewline is for one person. The first account is the owner, and nobody else can sign up.
    if ((await userCount()) > 0) throw new HttpError(403, 'This Crewline already has its owner. Sign in instead.');
    const user: User = { id: newId('u_'), email, name, role: 'owner', color: 'av1' };
    await db.query('insert into users (id, email, name, password_hash, role, color) values ($1, $2, $3, $4, $5, $6)', [
      user.id, user.email, user.name, await hashPassword(password), user.role, user.color,
    ]);
    await setSession(reply, req, user.id);
    await store.audit(user.id, 'workspace.created', user.id);
    return { user: publicUser(user) };
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!loginLimiter.allow('login:' + req.ip)) throw new HttpError(429, 'Too many sign-in attempts. Wait a few minutes and try again.');
    const body = (req.body ?? {}) as Body;
    const email = str(body.email, 200).toLowerCase();
    const password = typeof body.password === 'string' ? body.password.slice(0, 200) : '';
    const rows = await db.query<User & { password_hash: string }>('select * from users where email = $1', [email]);
    const row = rows[0];
    if (!accountLimiter.allow('login:' + email)) throw new HttpError(429, 'Too many sign-in attempts for this account. Wait a few minutes and try again.');
    const matches = await verifyPassword(password, row ? row.password_hash : dummyHash);
    // Crewline has one account, the owner's. Any other left over from older versions can't sign in.
    if (!row || !matches || row.role !== 'owner') throw new HttpError(401, "That email and password don't match.");
    await setSession(reply, req, row.id);
    return { user: publicUser(row) };
  });

  app.post('/api/auth/reset', async (req, reply) => {
    if (!loginLimiter.allow('reset:' + req.ip)) throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
    const body = (req.body ?? {}) as Body;
    const token = str(body.token, 200);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
    const rows = await db.query<{ user_id: string }>(
      `select r.user_id from password_resets r join users u on u.id = r.user_id
        where r.token_hash = $1 and r.used_at is null and r.expires_at > now() and u.role = 'owner'`,
      [hashToken(token)],
    );
    if (!rows[0]) throw new HttpError(403, 'This sign-in link is invalid, already used or expired. Make a new one on the server with node server/signin-link.ts.');
    const userId = rows[0].user_id;
    await db.query('update password_resets set used_at = now() where token_hash = $1', [hashToken(token)]);
    await db.query('update users set password_hash = $2 where id = $1', [userId, await hashPassword(password)]);
    await db.query('delete from sessions where user_id = $1', [userId]);
    hub.closeUser(userId);
    await store.audit(userId, 'password.reset', userId, 'used a sign-in link');
    await setSession(reply, req, userId);
    const user = (await db.query<User>('select id, email, name, role, color from users where id = $1', [userId]))[0];
    return { user: publicUser(user) };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    await deleteSession(db, req.cookies[SESSION_COOKIE]);
    if (req.cookies[SESSION_COOKIE]) hub.closeSession(hashToken(req.cookies[SESSION_COOKIE]));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // ---------- workspace ----------

  const githubStatus = async () => {
    const ids = (await db.query<{ id: string }>('select id from projects')).map((r) => r.id);
    return secrets.githubStatus(ids);
  };

  app.get('/api/state', async (req) => {
    const after = Number((req.query as { after?: string }).after) || 0;
    const opsOwner = permissionsOf(req.user!.role).includes('ops.manage');
    const [snapshot, github, machines, sshRequests, notifications] = await Promise.all([
      store.snapshot(), githubStatus(), opsOwner ? ops.machines() : [], opsOwner ? ops.requests() : [], store.notificationsFor(req.user!.id),
    ]);
    return {
      machines,
      sshRequests,
      notifications,
      me: { ...publicUser(req.user!), permissions: permissionsOf(req.user!.role) },
      agentMode: cfg.agentMode,
      github,
      githubReady: github.fromEnv || github.workspace.set,
      ...snapshot,
      // A browser that is catching up after losing its connection says which message it saw last. It is sent
      // the newer ones, and the ids of all it should now hold, so it can tell if it is missing any.
      ...(after > 0 ? { messages: snapshot.messages.filter((m) => m.id > after), messageIds: snapshot.messages.map((m) => m.id) } : {}),
    };
  });

  /** Messages a browser asks for when someone opens them: a discussion's earlier threads, an archived card's thread, or one thread. */
  app.get('/api/messages', async (req) => {
    const q = req.query as { scope?: string; before?: string; thread?: string };
    if (q.thread) {
      const messages = await store.thread(Number(q.thread) || 0);
      if (!messages.length) throw new HttpError(404, "That conversation doesn't exist.");
      return { messages, more: false };
    }
    const scope = str(q.scope, 80);
    if (!/^(p|c|card):./.test(scope)) throw new HttpError(400, 'Say which conversation.');
    return store.messagesOf(scope, Number(q.before) || undefined);
  });

  // ---------- Dev-Ops: machines and command approvals ----------

  const machineId = (req: FastifyRequest) => Number((req.params as { id: string }).id) || 0;

  app.post('/api/machines', async (req) => {
    await need(req, 'ops.manage', 'manage machines');
    const body = (req.body ?? {}) as Body;
    return { machine: await ops.addMachine(req.user!.id, { name: str(body.name, 40), host: str(body.host, 253), port: Number(body.port ?? 22), username: str(body.username, 32) }) };
  });

  app.delete('/api/machines/:id', async (req) => {
    await need(req, 'ops.manage', 'manage machines');
    await ops.removeMachine(req.user!.id, machineId(req));
    return { ok: true };
  });

  app.post('/api/machines/:id/scan', async (req) => {
    await need(req, 'ops.manage', 'manage machines');
    return { machine: await ops.scan(req.user!.id, machineId(req)) };
  });

  app.post('/api/machines/:id/trust', async (req) => {
    await need(req, 'ops.manage', 'manage machines');
    return { machine: await ops.trust(req.user!.id, machineId(req)) };
  });

  app.post('/api/machines/:id/test', async (req) => {
    await need(req, 'ops.manage', 'manage machines');
    return ops.test(req.user!.id, machineId(req));
  });

  app.post('/api/ssh-requests/:id/approve', async (req) => {
    await need(req, 'ops.manage', 'approve commands');
    return { request: await ops.decide(req.user!.id, machineId(req), true, str(((req.body ?? {}) as Body).note, 500)) };
  });

  app.post('/api/ssh-requests/:id/deny', async (req) => {
    await need(req, 'ops.manage', 'deny commands');
    return { request: await ops.decide(req.user!.id, machineId(req), false, str(((req.body ?? {}) as Body).note, 500)) };
  });

  app.post('/api/notifications/read', async (req) => {
    const body = (req.body ?? {}) as Body;
    const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is number => Number.isInteger(x)).slice(0, 200) : null;
    await store.markNotificationsRead(req.user!.id, ids);
    return { ok: true };
  });

  app.put('/api/settings/github-token', async (req) => {
    await workflow.setGithubToken(req.user!.id, null, str(((req.body ?? {}) as Body).token, 300));
    return { github: await githubStatus() };
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id/github-token', async (req) => {
    await workflow.setGithubToken(req.user!.id, req.params.id, str(((req.body ?? {}) as Body).token, 300));
    return { github: await githubStatus() };
  });

  const need = (req: FastifyRequest, permission: Permission, what: string) => workflow.mustCan(req.user!.id, permission, what);

  /** What was done in the workspace, and by whom: the owner or an agent. */
  app.get('/api/audit', async (req) => {
    await need(req, 'settings.manage', 'see the activity log');
    return { audit: await store.auditLog(150) };
  });

  app.patch('/api/settings', async (req) => {
    await need(req, 'settings.manage', 'change settings');
    const body = (req.body ?? {}) as Body;
    const patch: Record<string, unknown> = {};
    if (body.maxConcurrent !== undefined) {
      const n = Number(body.maxConcurrent);
      if (!Number.isInteger(n) || n < 1 || n > 10) throw new HttpError(400, 'Agents at once must be a whole number from 1 to 10.');
      patch.maxConcurrent = n;
    }
    if (body.runTimeoutMinutes !== undefined) {
      const n = Number(body.runTimeoutMinutes);
      if (!Number.isInteger(n) || n < 5 || n > 240) throw new HttpError(400, 'How often to check on long work must be from 5 to 240 minutes.');
      patch.runTimeoutMinutes = n;
    }
    if (body.archiveDoneAfterDays !== undefined) {
      const n = Number(body.archiveDoneAfterDays);
      if (!Number.isInteger(n) || n < 0 || n > 365) throw new HttpError(400, 'Days before archiving must be a whole number from 0 to 365. Use 0 to never archive automatically.');
      patch.archiveDoneAfterDays = n;
    }
    if (typeof body.requireHumanForAll === 'boolean') patch.requireHumanForAll = body.requireHumanForAll;
    if (typeof body.backlogCheckIns === 'boolean') patch.backlogCheckIns = body.backlogCheckIns;
    if (body.checkInEveryMinutes !== undefined) {
      const n = Number(body.checkInEveryMinutes);
      if (!CHECKIN_EVERY.includes(n)) throw new HttpError(400, 'Choose how often the Project Manager checks in from the list.');
      patch.checkInEveryMinutes = n;
    }
    if (typeof body.opsAutoRun === 'boolean') {
      await need(req, 'ops.manage', 'change how Dev-Ops commands are approved');
      patch.opsAutoRun = body.opsAutoRun;
    }
    if (typeof body.defaultModel === 'string') {
      const m = body.defaultModel.trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{1,79}$/.test(m)) throw new HttpError(400, 'Enter a model id like claude-sonnet-5-6.');
      patch.defaultModel = m;
    }
    if (typeof body.fallbackModel === 'string') {
      const m = body.fallbackModel.trim();
      if (m && !/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{1,79}$/.test(m)) throw new HttpError(400, 'Enter a model id like claude-sonnet-5-6, or leave it empty.');
      patch.fallbackModel = m;
    }
    if (typeof body.teamInstructions === 'string') patch.teamInstructions = body.teamInstructions.trim().slice(0, 6000);
    if (typeof body.resumeAfterRestart === 'boolean') patch.resumeAfterRestart = body.resumeAfterRestart;
    const settings = await store.updateSettings(patch);
    await store.audit(req.user!.id, 'settings.changed', '', Object.entries(patch).map(([k, v]) => `${k}=${String(v).replace(/\s+/g, ' ').slice(0, 80)}`).join(', '));
    runtime.pump();
    return { settings };
  });

  app.post('/api/projects', async (req) => {
    await need(req, 'workspace.write', 'create projects');
    const body = (req.body ?? {}) as Body;
    const name = str(body.name, 60);
    const key = str(body.key, 5).toUpperCase();
    if (!name) throw new HttpError(400, 'Give the project a name.');
    if (!/^[A-Z]{2,5}$/.test(key)) throw new HttpError(400, 'The key needs 2 to 5 letters, like CHK.');
    return { project: await workflow.createProject(req.user!.id, { name, key, desc: str(body.desc, 240) }) };
  });

  // ---------- named checks: the owner adds, approves and removes them; agents run them ----------

  app.post<{ Params: { id: string } }>('/api/projects/:id/checks', async (req) => {
    await need(req, 'settings.manage', 'change checks');
    const project = await store.getProject(req.params.id);
    if (!project) throw new HttpError(404, "That project doesn't exist.");
    if (!project.repoUrl) throw new HttpError(400, 'Link a repository first: checks run on its code.');
    const input = checkInput((req.body ?? {}) as Body);
    const check = await store.addCheck(project.id, input, 'active', req.user!.id);
    await store.audit(req.user!.id, 'check.saved', project.id, check.name);
    return { check };
  });

  // ---- skills ----

  app.post('/api/skills/preview', async (req) => {
    await need(req, 'settings.manage', 'add skills');
    return { preview: await runtime.skills.preview(str((req.body as Body | undefined)?.url, 400)) };
  });

  app.post('/api/skills', async (req) => {
    await need(req, 'settings.manage', 'install skills');
    const body = (req.body ?? {}) as Body;
    const names = Array.isArray(body.names) ? body.names.map((n: unknown) => String(n)) : [];
    return { skills: await runtime.skills.install(req.user!.id, str(body.url, 400), names) };
  });

  app.post<{ Params: { name: string } }>('/api/skills/:name/update', async (req) => {
    await need(req, 'settings.manage', 'update skills');
    return { skill: await runtime.skills.update(req.user!.id, req.params.name) };
  });

  app.delete<{ Params: { name: string } }>('/api/skills/:name', async (req) => {
    await need(req, 'settings.manage', 'remove skills');
    await runtime.skills.remove(req.user!.id, req.params.name);
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/agents/:id/skills', async (req) => {
    await need(req, 'settings.manage', "choose agents' skills");
    const agent = await store.getAgent(req.params.id);
    if (!agent || agent.archived) throw new HttpError(404, "That agent doesn't exist.");
    const body = (req.body ?? {}) as Body;
    const names = Array.isArray(body.skills) ? body.skills.map((n: unknown) => String(n)) : [];
    await runtime.skills.setForAgent(req.user!.id, agent, names);
    return { skills: await store.skills() };
  });

  app.put<{ Params: { name: string } }>('/api/skills/:name/everyone', async (req) => {
    await runtime.skills.setEveryone(req.user!.id, req.params.name, (req.body as Body | undefined)?.everyone === true);
    return { skills: await store.skills() };
  });

  /** How agents work in one project: its instructions, which agents work or only read there, and skills turned off. */
  app.put<{ Params: { id: string } }>('/api/projects/:id/rules', async (req) => {
    if (!(await store.getProject(req.params.id))) throw new HttpError(404, "That project doesn't exist.");
    const body = (req.body ?? {}) as Body;
    const patch: { instructions?: string; ownInstructions?: boolean; agentRoles?: Record<string, 'read' | 'none'>; skillsOff?: string[] } = {};
    if (typeof body.instructions === 'string') patch.instructions = body.instructions.trim().slice(0, 6000);
    if (typeof body.ownInstructions === 'boolean') patch.ownInstructions = body.ownInstructions;
    if (body.agentRoles && typeof body.agentRoles === 'object') {
      const agents = await store.agents();
      patch.agentRoles = {};
      for (const [id, role] of Object.entries(body.agentRoles as Record<string, unknown>)) {
        const agent = agents.find((a) => a.id === id && !a.archived);
        if (!agent) throw new HttpError(400, `There is no agent "${id}".`);
        if (role !== 'work' && role !== 'read' && role !== 'none') throw new HttpError(400, 'An agent works in a project, only reads there, or has no access.');
        if (role !== 'work' && (agent.isLead || agent.isOps || agent.isRemote)) throw new HttpError(400, `${agent.name} can't be limited per project.`);
        if (role !== 'work') patch.agentRoles[id] = role;
      }
    }
    if (Array.isArray(body.skillsOff)) {
      const installed = new Set((await store.skills()).map((k) => k.name));
      patch.skillsOff = [...new Set(body.skillsOff.map((s: unknown) => String(s)))].filter((s) => installed.has(s as string)) as string[];
    }
    const project = await store.updateProject(req.params.id, patch);
    await store.audit(req.user!.id, 'project.rules', req.params.id, Object.keys(patch).join(', '));
    return { project };
  });

  const checkId = (req: FastifyRequest) => Number((req.params as { id: string }).id) || 0;

  app.post<{ Params: { id: string } }>('/api/checks/:id/approve', async (req) => {
    await need(req, 'settings.manage', 'approve checks');
    return { check: await runtime.checks.decide(req.user!.id, checkId(req), true) };
  });

  app.post<{ Params: { id: string } }>('/api/checks/:id/decline', async (req) => {
    await need(req, 'settings.manage', 'decline checks');
    return { check: await runtime.checks.decide(req.user!.id, checkId(req), false) };
  });

  app.delete<{ Params: { id: string } }>('/api/checks/:id', async (req) => {
    await need(req, 'settings.manage', 'remove checks');
    const check = await store.deleteCheck(checkId(req));
    if (!check) throw new HttpError(404, "That check doesn't exist.");
    await store.audit(req.user!.id, 'check.removed', check.projectId, check.name);
    return { ok: true };
  });

  app.patch<{ Params: { id: string } }>('/api/projects/:id', async (req) => {
    const body = (req.body ?? {}) as Body;
    return { project: await workflow.setRepo(req.user!.id, req.params.id, { repoUrl: str(body.repoUrl, 300), defaultBranch: str(body.defaultBranch, 100) }) };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/archive-done', async (req) => {
    await need(req, 'workspace.write', 'archive cards');
    return { archived: await workflow.archiveDone(req.user!.id, req.params.id) };
  });

  app.put<{ Params: { id: string } }>('/api/projects/:id/verify', async (req) => {
    const body = (req.body ?? {}) as Body;
    return { project: await workflow.setVerify(req.user!.id, req.params.id, body.verify === true, str(body.steps, 4000)) };
  });

  app.post<{ Params: { id: string } }>('/api/projects/:id/test-repo', async (req) => {
    return { message: await workflow.testRepo(req.user!.id, req.params.id) };
  });

  app.post('/api/channels', async (req) => {
    await need(req, 'workspace.write', 'create channels');
    const body = (req.body ?? {}) as Body;
    const name = str(body.name, 40).toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new HttpError(400, 'Use lowercase letters, numbers and dashes for the channel name.');
    let channel = await store.createChannel(req.user!.id, { name, desc: str(body.desc, 140) });
    const wanted = Array.isArray(body.agents) ? body.agents.filter((x): x is string => typeof x === 'string') : [];
    if (wanted.length) {
      await need(req, 'agents.manage', 'add agents to channels');
      channel = await store.setChannelAgents(channel.id, await channelAgentIds(wanted));
      await store.audit(req.user!.id, 'channel.agents', channel.id, channel.agents.join(', '));
    }
    return { channel };
  });

  /** Keeps only agents that exist. */
  async function channelAgentIds(ids: string[]): Promise<string[]> {
    const agents = await store.agents();
    return ids.filter((id) => agents.some((a) => a.id === id));
  }

  app.put<{ Params: { id: string } }>('/api/channels/:id/agents', async (req) => {
    await need(req, 'agents.manage', 'change which agents are in a channel');
    const existing = await store.getChannel(req.params.id);
    if (!existing) throw new HttpError(404, "That channel doesn't exist.");
    const body = (req.body ?? {}) as Body;
    const wanted = Array.isArray(body.agents) ? body.agents.filter((x): x is string => typeof x === 'string') : [];
    const channel = await store.setChannelAgents(req.params.id, await channelAgentIds(wanted));
    await store.audit(req.user!.id, 'channel.agents', channel.id, channel.agents.join(', ') || 'none');
    return { channel };
  });

  app.post('/api/messages', async (req) => {
    await need(req, 'workspace.write', 'post messages');
    const body = (req.body ?? {}) as Body;
    const scope = str(body.scope, 100);
    const text = str(body.text, 6000);
    const parent = Number.isInteger(body.parent) ? (body.parent as number) : null;
    if (!text) throw new HttpError(400, 'Write a message first.');
    return { message: await workflow.humanPost(req.user!.id, scope, parent, text) };
  });

  app.post('/api/cards', async (req) => {
    await need(req, 'workspace.write', 'create cards');
    const body = (req.body ?? {}) as Body;
    const title = str(body.title, 120);
    if (!title) throw new HttpError(400, 'Give the card a title.');
    return { card: await workflow.createCard(req.user!.id, str(body.project, 20), title) };
  });

  app.patch<{ Params: { id: string } }>('/api/cards/:id', async (req) => {
    await need(req, 'workspace.write', 'change cards');
    const body = (req.body ?? {}) as Body;
    const patch: { col?: string; who?: string | null; title?: string; desc?: string } = {};
    if (typeof body.col === 'string') patch.col = body.col;
    if (body.who === null || typeof body.who === 'string') patch.who = body.who ? String(body.who).slice(0, 100) : null;
    if (typeof body.title === 'string' && str(body.title, 120)) patch.title = str(body.title, 120);
    if (typeof body.desc === 'string') patch.desc = str(body.desc, 4000);
    if (typeof body.archived === 'boolean') return { card: await workflow.archiveCard(req.params.id, body.archived) };
    return { card: await workflow.updateCard(req.user!.id, req.params.id, patch) };
  });

  app.post<{ Params: { id: string } }>('/api/cards/:id/approve', async (req) => {
    return { card: await workflow.approve(req.user!.id, req.params.id) };
  });

  app.post<{ Params: { id: string } }>('/api/cards/:id/changes', async (req) => {
    await need(req, 'workspace.write', 'request changes');
    return { card: await workflow.requestChanges(req.user!.id, req.params.id) };
  });

  app.delete<{ Params: { id: string } }>('/api/cards/:id', async (req) => {
    await workflow.deleteCard(req.user!.id, req.params.id);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/messages/:id', async (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(400, 'That message id is not valid.');
    const msg = await store.getMessage(id);
    return { ids: await workflow.deleteMessage(req.user!.id, id) };
  });

  app.get<{ Params: { id: string } }>('/api/cards/:id/diff', async (req) => {
    const card = await store.getCard(req.params.id);
    if (!card) throw new HttpError(404, "That card doesn't exist.");
    return { diff: await runtime.cardDiff(card) };
  });

  const agentFields = (body: Body) => {
    const patch: Partial<{ name: string; role: string; model: string; instructions: string; canCode: boolean; maxTurns: number; briefing: string; plainEnglish: boolean }> = {};
    if (typeof body.briefing === 'string') patch.briefing = body.briefing.trim().slice(0, 8000);
    if (typeof body.name === 'string') patch.name = str(body.name, 40);
    if (typeof body.role === 'string') patch.role = str(body.role, 60);
    if (typeof body.model === 'string') patch.model = str(body.model, 80);
    if (typeof body.instructions === 'string') patch.instructions = body.instructions.trim().slice(0, 8000);
    if (typeof body.canCode === 'boolean') patch.canCode = body.canCode;
    if (typeof body.plainEnglish === 'boolean') patch.plainEnglish = body.plainEnglish;
    if (body.maxTurns !== undefined) patch.maxTurns = Number(body.maxTurns);
    return patch;
  };

  app.post<{ Params: { id: string } }>('/api/agents/:id/shell', async (req) => {
    await need(req, 'agents.manage', 'change what agents can run');
    const grant = ((req.body ?? {}) as Body).grant;
    if (typeof grant !== 'boolean') throw new HttpError(400, 'Say whether to grant full shell access.');
    return { agent: await runtime.decideShellAccess(req.user!.id, req.params.id, grant) };
  });

  app.post('/api/agents', async (req) => {
    const f = agentFields((req.body ?? {}) as Body);
    const settings = await store.settings();
    return {
      agent: await workflow.createAgent(req.user!.id, {
        name: f.name ?? '', role: f.role ?? '', model: f.model || settings.defaultModel, instructions: f.instructions ?? '', canCode: f.canCode ?? true,
      }),
    };
  });

  app.patch<{ Params: { id: string } }>('/api/agents/:id', async (req) => {
    const body = (req.body ?? {}) as Body;
    if (typeof body.paused === 'boolean') return { agent: await workflow.setPaused(req.user!.id, req.params.id, body.paused) };
    return { agent: await workflow.editAgent(req.user!.id, req.params.id, agentFields(body)) };
  });

  /** The owner adds a remote agent directly, reporting to the Project Manager, for one project. */
  app.post('/api/agents/remote', async (req) => {
    await need(req, 'agents.manage', 'invite remote agents');
    const body = (req.body ?? {}) as Body;
    const project = await store.getProject(str(body.projectId, 20));
    if (!project) throw new HttpError(400, 'Choose the project this agent will work in.');
    const name = str(body.name, 40);
    const role = str(body.role, 60);
    const briefing = typeof body.briefing === 'string' && body.briefing.trim()
      ? body.briefing.trim().slice(0, 8000)
      : `You are ${name || 'a remote agent'}, a ${role || 'remote agent'} on the project "${project.name}". The Project Manager will give you tasks; do each one carefully, keep the people in the thread informed, and ask when something is unclear.`;
    const lead = await store.lead();
    const agent = await runtime.createAgent(
      { name, role, model: 'remote', instructions: '', canCode: false, isRemote: true, projectId: project.id, briefing },
      lead?.id,
    );
    await store.postMessage('p:' + project.id, null, 'system', `@{${req.user!.id}} added ${agent.name} (${agent.role}) as a remote agent reporting to ${lead?.name ?? 'the Project Manager'}.`);
    await store.audit(req.user!.id, 'remote-agent.added', agent.id, `for ${project.name}`);
    return { agent };
  });

  /** Makes a fresh token for a remote agent (replacing any earlier one) and returns its invite prompt, once. */
  app.post<{ Params: { id: string } }>('/api/agents/:id/invite', async (req) => {
    await need(req, 'agents.manage', 'invite remote agents');
    const agent = await store.getAgent(req.params.id);
    if (!agent || agent.archived || !agent.isRemote) throw new HttpError(404, "That remote agent doesn't exist.");
    const token = newAgentToken();
    const updated = (await store.updateAgent(agent.id, { tokenHash: hashAgentToken(token) }))!;
    const host = (cfg.trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
    const baseUrl = `${req.protocol}://${host}`;
    await store.audit(req.user!.id, 'remote-agent.invite', agent.id, 'new invite prompt');
    return { agent: updated, prompt: await runtime.invitePrompt(updated, baseUrl, token) };
  });

  app.delete<{ Params: { id: string } }>('/api/agents/:id/invite', async (req) => {
    await need(req, 'agents.manage', 'revoke remote agents');
    const agent = await store.getAgent(req.params.id);
    if (!agent || !agent.isRemote) throw new HttpError(404, "That remote agent doesn't exist.");
    await runtime.stopAllFor(agent.id, `${agent.name}'s access was revoked.`, true);
    await store.audit(req.user!.id, 'remote-agent.revoked', agent.id);
    return { agent: await store.updateAgent(agent.id, { tokenHash: null, status: 'idle', task: null }) };
  });

  registerMcp(app, runtime);

  app.delete<{ Params: { id: string } }>('/api/agents/:id', async (req) => {
    await workflow.removeAgent(req.user!.id, req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/runs/:id/stop', async (req) => {
    await need(req, 'agents.manage', 'stop agent runs');
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, "That run doesn't exist.");
    return { run: await runtime.stop(id) };
  });

  // What a run did, step by step.
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/runs/:id/steps', async (req) => {
    const id = Number(req.params.id);
    const run = Number.isInteger(id) && id > 0 ? await store.getRun(id) : null;
    if (!run) throw new HttpError(404, "That run doesn't exist.");
    const after = Number(req.query.after ?? 0);
    return { steps: await store.runSteps(run.id, Number.isInteger(after) && after > 0 ? after : 0) };
  });

  // How the agents did: tokens, requests, runs and card flow.
  app.get<{ Querystring: { days?: string; tz?: string } }>('/api/usage', async (req) => {
    await need(req, 'settings.manage', 'see usage and analytics');
    const days = [1, 7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const tz = Number(req.query.tz ?? 0);
    return { ...(await store.analytics(days, Number.isFinite(tz) ? Math.max(-840, Math.min(840, Math.round(tz))) : 0)), limits: await store.limits() };
  });

  // ---------- live updates ----------

  app.get('/ws', { websocket: true }, async (socket, req) => {
    socket.on('error', () => {});
    const user = sameOrigin(req) ? await userForToken(db, req.cookies[SESSION_COOKIE]) : null;
    if (!user) {
      socket.close(4401, 'sign in first');
      return;
    }
    hub.add(socket, user.id, hashToken(req.cookies[SESSION_COOKIE]!));
    socket.on('close', () => hub.remove(socket));
  });

  await runtime.boot();

  return {
    app,
    db,
    runtime,
    ops,
    close: async () => {
      runtime.shutdown();
      clearInterval(recheckTabs);
      hub.close();
      await app.close();
      await db.close();
    },
  };
}
