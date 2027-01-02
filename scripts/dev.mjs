// Runs the server, restarting it when its files change, and Vite in front of it with instant updates of the interface.
// npm run dev, or npm run dev -- demo. Keeps its own data in ./data, so it never touches the Crewline you work with.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer as probe } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const words = process.argv.slice(2), demo = words[0] === 'demo';
const free = (from) => new Promise((done, fail) => {
  const s = probe();
  s.once('error', () => (from > 65000 ? fail(new Error('No free port')) : free(from + 1).then(done, fail)));
  s.listen(from, '127.0.0.1', () => s.close(() => done(from)));
});

const back = await free(4850), front = await free(5173), data = join(root, 'data', demo ? 'demo' : 'dev'), origin = `http://127.0.0.1:${front}`;
mkdirSync(data, { recursive: true });
const args = ['--watch', '--watch-preserve-output', join(root, 'packages', 'server', 'src', 'main.ts'), demo ? 'demo' : 'start', ...words.slice(demo ? 1 : 0), '--no-open', '--port', String(back), '--data', data, '--origin', origin];
const server = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });

// Vite passes on what the browser asks for. The Host and Origin stay as they were, so the server's own checks also hold here.
process.env.CREWLINE_SERVER = `http://127.0.0.1:${back}`;
const { createServer } = await import('vite');
const vite = await createServer({ root: join(root, 'packages', 'web'), server: { port: front, strictPort: true } });
await vite.listen();
console.log(`Interface at ${origin}. Use the sign-in link below once the server is up.\n`);

const stop = async () => { server.kill(); await vite.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => { void vite.close().then(() => process.exit(code ?? 0)); });
