// Makes the published package in packages/crewline: the interface, the server in a few plain files, the demo's sample project
// and the licences of everything inside. The package has no dependencies of its own, so installing it is one small download.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { build as buildWeb } from 'vite';
import { thirdParty } from './licences.mjs';
import { versions } from './version.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), at = (...p) => join(root, ...p);
const target = at('packages', 'crewline'), dist = join(target, 'dist'), web = at('packages', 'web'), server = at('packages', 'server', 'src');
// Made beside the old one and swapped at the end, so a build that fails leaves the last good one in place.
const next = join(target, `.dist-${process.pid}`);

const apart = versions().filter((v, _, all) => v.version !== all[0].version);
if (apart.length) throw new Error(`These versions differ from the root package.json: ${apart.map((v) => `${v.file} (${v.version})`).join(', ')}. Run node scripts/version.mjs <version>.`);

const bundled = new Set();
/** Notes which files end up inside, for the list of licences. Fonts and styles have no module of their own, only an original file. */
const note = {
  name: 'note-what-is-inside',
  generateBundle(_, output) {
    for (const o of Object.values(output)) for (const id of o.type === 'chunk' ? Object.entries(o.modules).filter(([, m]) => m.renderedLength).map(([id]) => id) : (o.originalFileNames ?? []).map((f) => resolve(web, f))) bundled.add(id);
  },
};
/** The socket library tries these two and does well without them. Left alone, it would pick up whatever happens to be installed nearby. */
const withoutSpeedups = {
  name: 'without-optional-speedups',
  resolveId: (id) => (/^(bufferutil|utf-8-validate)$/.test(id) ? '\0absent.cjs' : null),
  load: (id) => (id === '\0absent.cjs' ? { code: "throw new Error('Not included');", moduleType: 'js' } : null),
};
const inNode = (id) => id.startsWith('node:') || builtinModules.includes(id);

rmSync(next, { recursive: true, force: true });
try {
  mkdirSync(next, { recursive: true });
  await buildWeb({ root: web, configFile: join(web, 'vite.config.ts'), logLevel: 'warn', plugins: [note], build: { outDir: join(next, 'web'), emptyOutDir: true, chunkSizeWarningLimit: 1000 } });
  // Running from source uses this copy.
  cpSync(join(next, 'web'), join(next, 'copy'), { recursive: true });
  swap(join(next, 'copy'), join(web, 'dist'));
  rmSync(join(next, 'web', '.vite'), { recursive: true, force: true });

  const bundle = await rolldown({
    input: { main: join(server, 'main.ts'), server: join(server, 'index.ts') }, platform: 'node', tsconfig: false, plugins: [withoutSpeedups, note], onLog: (level, log) => { throw new Error(`${level}: ${log.message}`); },
    external: inNode,
  });
  const { output } = await bundle.write({ dir: next, format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js', minify: false });
  await bundle.close();
  const outside = new Set(output.flatMap((o) => (o.type === 'chunk' ? [...o.imports, ...o.dynamicImports] : [])).filter((id) => !output.some((o) => o.fileName === id) && !inNode(id)));
  if (outside.size) throw new Error(`The server still needs ${[...outside].join(', ')} from outside.`);
  writeFileSync(join(next, 'package.json'), '{ "type": "module" }\n');
  writeFileSync(join(next, 'built.json'), `${JSON.stringify(madeFrom())}\n`);

  // Beside the server's files, because that is where the code looks: in the source they are beside it too.
  cpSync(join(server, 'engine', 'bridge.mjs'), join(next, 'bridge.mjs'));
  for (const part of ['app', 'earlier']) cpSync(at('packages', 'adapters', 'demo-project', part), join(next, part), { recursive: true });
  // npm leaves out every file called .gitignore. createDemoProject gives this one its name back.
  renameSync(join(next, 'app', '.gitignore'), join(next, 'app', 'gitignore'));

  writeFileSync(join(target, 'THIRD-PARTY.md'), thirdParty(bundled, root));
  for (const file of ['README.md', 'LICENSE']) {
    if (existsSync(at(file))) cpSync(at(file), join(target, file));
    else console.warn(`There is no ${file} yet, so the package goes without one.`);
  }
  swap(next, dist);
} finally { rmSync(next, { recursive: true, force: true }); }

const files = readdirSync(dist).filter((f) => f.endsWith('.js'));
console.log(`Built packages/crewline ${versions()[0].version}: ${files.join(', ')}, and the interface.`);

/** Which commit this is, so that it can later tell whether there is a newer one. A build without git, as for the container, is told. */
function madeFrom() {
  const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim() || null; } catch { return null; } };
  const { BUILT_COMMIT, BUILT_BRANCH, BUILT_FROM } = process.env, here = !BUILT_COMMIT && git('rev-parse', '--show-toplevel') && resolve(git('rev-parse', '--show-toplevel')) === root;
  const branch = here ? git('symbolic-ref', '--short', '-q', 'HEAD') : null, url = BUILT_FROM || (here ? git('remote', 'get-url', (branch && git('config', '--get', `branch.${branch}.remote`)) || 'origin') : null);
  // The package can be given to others, so no name or password stays in the address, and no folder of this computer.
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(url ?? ''), from = ssh ? `https://${ssh[1]}/${ssh[2]}` : url?.replace(/^(https?:\/\/)[^/@]*@/, '$1') ?? null;
  return { commit: BUILT_COMMIT || (here ? git('rev-parse', 'HEAD') : null), branch: BUILT_BRANCH || branch, from: /^https?:/.test(from ?? '') ? from : null };
}
function swap(from, to) {
  rmSync(to, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  renameSync(from, to);
}
