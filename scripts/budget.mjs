// Fails when what people have to download has grown past these limits. Run it after npm run build.
// Raising a limit is fine when there is a reason. The point is that somebody decides it.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const LIMIT = { 'First load, scripts': 185, 'First load, styles': 14, 'With a job open, scripts': 265, 'Showing changes, scripts': 125, 'The package, packed': 2000, 'The package, unpacked': 9000 }, MOST_FILES = 250;

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), web = join(root, 'packages', 'web', 'dist');
const manifest = JSON.parse(readFileSync(join(web, '.vite', 'manifest.json'), 'utf8'));
const size = (files) => [...files].reduce((sum, f) => sum + gzipSync(readFileSync(join(web, f))).length, 0) / 1024;
/** A chunk with everything it can't start without. */
const needs = (key, seen = new Set()) => { if (!seen.has(key)) { seen.add(key); for (const k of manifest[key].imports ?? []) needs(k, seen); } return seen; };
const files = (key, field) => new Set([...needs(key)].flatMap((k) => (field === 'file' ? manifest[k].file : manifest[k][field] ?? [])));
const beyond = (key, had) => new Set([...files(key, 'file')].filter((f) => !had.has(f)));

const first = files('index.html', 'file'), job = beyond('src/features/job/JobPage.tsx', first);
const cli = process.env.npm_execpath;
const [packed] = JSON.parse(execFileSync(cli ? process.execPath : 'npm', [...(cli ? [cli] : []), 'pack', '--dry-run', '--json'], { cwd: join(root, 'packages', 'crewline'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: !cli && process.platform === 'win32' }));
const measured = {
  'First load, scripts': size(first), 'First load, styles': size(files('index.html', 'css')), 'With a job open, scripts': size(first) + size(job),
  'Showing changes, scripts': size(beyond('src/features/job/changes/CodeDiff.tsx', new Set([...first, ...job]))),
  'The package, packed': packed.size / 1024, 'The package, unpacked': packed.unpackedSize / 1024,
};

let over = packed.entryCount > MOST_FILES;
for (const [what, limit] of Object.entries(LIMIT)) {
  const kb = measured[what], bad = kb > limit;
  over ||= bad;
  console.log(`${bad ? 'over' : 'ok  '}  ${what.padEnd(26)} ${kb.toFixed(1).padStart(8)} KB of ${limit}`);
}
console.log(`${packed.entryCount > MOST_FILES ? 'over' : 'ok  '}  ${'Files in the package'.padEnd(26)} ${String(packed.entryCount).padStart(8)}    of ${MOST_FILES}`);
if (over) { console.error('\nThat is more than people should have to download. Make it smaller, or raise the limit in scripts/budget.mjs and say why.'); process.exit(1); }
