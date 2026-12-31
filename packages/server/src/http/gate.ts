import { isIP } from 'node:net';
import type { Config } from '../ports.ts';

/**
 * This server can run commands, so any web page the person has open is a possible attacker. Two exact rules stop them:
 * the Host must be one of ours (a page can point its own name at 127.0.0.1), and anything that changes something,
 * the socket included, must come from a page this server sent.
 */
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'], ANY = ['0.0.0.0', '::'];
export const isLoopback = (address: string): boolean => address === 'localhost' || address === '::1' || address === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(address);

export interface Gate { host(host: string | undefined): boolean; origin(origin: string | undefined, host: string | undefined): boolean; secure(origin: string | undefined): boolean }

export function createGate(config: Pick<Config, 'origins' | 'host'>): Gate {
  const origins = new Set(config.origins.map((o) => new URL(o).origin)), hosts = new Set(config.origins.map((o) => new URL(o).host));
  // A page can point a name at this computer, but not a bare address, so the one we were told to listen on is safe to answer to.
  const names = new Set(isIP(config.host) && !ANY.includes(config.host) ? [...LOOPBACK, isIP(config.host) === 6 ? `[${config.host}]` : config.host] : LOOPBACK);
  const ours = (host: string): boolean => names.has(host.toLowerCase().replace(/:\d{1,5}$/, ''));
  return {
    host: (host) => !!host && (ours(host) || hosts.has(host.toLowerCase())),
    // Any port counts for Host, because containers and tunnels map them. Origin has to name the very same one, so other local servers stay out.
    origin: (origin, host) => !!origin && (origins.has(origin) || (!!host && ours(host) && origin === `http://${host.toLowerCase()}`)),
    secure: (origin) => !!origin?.startsWith('https://'),
  };
}

export const HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
/** Styles may be inline because positioned popups and the diff view set them. Scripts may not, except ones in our own index.html, by hash. */
export const contentPolicy = (scriptHashes: string[] = []): string => [
  `default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'${scriptHashes.map((h) => ` '${h}'`).join('')}`, `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: blob:`, `font-src 'self' data:`, `connect-src 'self'`, `worker-src 'self' blob:`, `manifest-src 'self'`, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`,
].join('; ');
