import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { contentPolicy } from './gate.ts';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const SQUEEZE = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.webmanifest', '.txt']);
/** The name holds a hash of the contents, so it can be kept for ever. */
const HASHED = /[-.][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;
interface Asset { raw: Buffer; br?: Buffer; gzip?: Buffer; type: string; etag: string; cache: string }

const EMPTY = `<!doctype html><meta charset="utf-8"><title>Crewline</title><body style="font:16px system-ui;margin:4rem auto;max-width:32rem"><h1>Almost there</h1><p>The interface isn't built yet. Run <code>npm run build</code>, then start Crewline again.</p>`;

export interface Site { answer(path: string, headers: Headers): Response | null; ready: Promise<void> }

/** The built interface, read once at start-up. A request can only pick from this list, so no path in it ever reaches the disk. */
export function createSite(dir: string | null): Site {
  const files = new Map<string, Asset>();
  const add = (path: string, raw: Buffer): void => {
    const ext = extname(path);
    files.set(path, { raw, type: TYPES[ext] ?? 'application/octet-stream', etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`,
      cache: path.startsWith('/assets/') && HASHED.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache' });
  };
  if (dir && existsSync(join(dir, 'index.html')))
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      const file = join(f.parentPath, f.name), path = `/${relative(dir, file).split(sep).join('/')}`;
      if (f.isFile() && !/\.(map|br|gz)$|\/\./.test(path)) add(path, readFileSync(file));
    }
  else add('/index.html', Buffer.from(EMPTY));
  const index = files.get('/index.html')!;
  const inline = [...index.raw.toString().matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => `sha256-${createHash('sha256').update(m[1]!).digest('base64')}`);
  const policy = contentPolicy(inline);

  // Done after start-up so it never delays opening. Until then files go out as they are.
  const ready = (async () => {
    for (const [path, a] of files) if (SQUEEZE.has(extname(path)) && a.raw.length > 1000) {
      a.gzip = await promisify(gzip)(a.raw);
      a.br = await promisify(brotliCompress)(a.raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: a.raw.length } });
    }
  })();

  return {
    ready,
    answer(path, headers) {
      // A path with no file behind it is a page of the app, and the app works out what to show.
      const asset = files.get(path) ?? (extname(path) ? null : index);
      if (!asset) return null;
      const accepts = headers.get('accept-encoding') ?? '';
      const [body, encoding] = asset.br && /\bbr\b/.test(accepts) ? [asset.br, 'br'] : asset.gzip && /\bgzip\b/.test(accepts) ? [asset.gzip, 'gzip'] : [asset.raw, null];
      const out: Record<string, string> = { 'content-type': asset.type, 'cache-control': asset.cache, etag: asset.etag, vary: 'accept-encoding' };
      if (asset === index) out['content-security-policy'] = policy;
      if (headers.get('if-none-match')?.includes(asset.etag)) return new Response(null, { status: 304, headers: out });
      if (encoding) out['content-encoding'] = encoding;
      return new Response(new Uint8Array(body), { headers: { ...out, 'content-length': String(body.length) } });
    },
  };
}
