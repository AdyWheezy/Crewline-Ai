// Finds the licence of every package whose code is inside the bundle, and writes them all into one file.
// Stops the build on a licence that asks more of people than keeping its text. Fonts may use the Open Font License.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const FINE = new Set(['MIT', 'MIT-0', 'ISC', 'BSD-2-CLAUSE', 'BSD-3-CLAUSE', '0BSD', 'APACHE-2.0', 'UNLICENSE', 'CC0-1.0', 'BLUEOAK-1.0.0', 'ZLIB', 'PYTHON-2.0']);
const FONTS = /^@fontsource(-variable)?\//;

/** Understands "MIT", "(MIT OR GPL-3.0)" and "MIT AND ISC". Anything else is not fine until somebody has read it. */
export function isFine(licence, name = '') {
  const text = String(licence ?? '').trim().replace(/^\((.*)\)$/, '$1').toUpperCase();
  if (!text || /[()]/.test(text)) return false;
  return text.split(/\s+OR\s+/).some((any) => any.split(/\s+AND\s+/).every((one) => FINE.has(one) || (one === 'OFL-1.1' && FONTS.test(name))));
}

/** The package a file belongs to: the nearest package.json that has a name and a version. Some folders have one with only a type in it. */
function packageOf(file) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const { name, version, license, author, homepage, repository } = JSON.parse(readFileSync(manifest, 'utf8'));
    if (name && version) return { dir, name, version, licence: typeof license === 'object' ? license?.type : license, author: typeof author === 'object' ? author?.name : author, home: homepage ?? repository?.url ?? repository };
  }
  return null;
}

const HEAD = `# Other people's work inside Crewline

Crewline is published as one bundle. These are the packages whose code, styles or fonts are in it, with their licences.
This file is made by the build. Crewline's own licence is in LICENSE.
`;

export function thirdParty(ids, root) {
  const found = new Map();
  const add = (file) => {
    const p = packageOf(file);
    if (!p || p.name.startsWith('@crewline/') || p.name === 'crewline-workspace' || p.name === 'crewline-ai') return;
    found.set(`${p.name}@${p.version}`, p);
  };
  for (const id of ids) {
    const file = id.replace(/^\0/, '').replace(/\?.*$/, '');
    // Vite and Rolldown add a few lines of their own.
    if (/^(vite|rolldown)[/:]/.test(file)) add(join(root, 'node_modules', file.match(/^\w+/)[0], 'package.json'));
    else if (file.includes('node_modules')) add(file);
  }
  // Its base styles are written into ours, and nothing in the bundle says so.
  add(join(root, 'node_modules', 'tailwindcss', 'package.json'));

  const all = [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en', { numeric: true }));
  const bad = all.filter((p) => !isFine(p.licence, p.name));
  if (bad.length) throw new Error(`These can't go into the package until somebody has looked at their licence:\n${bad.map((p) => `  ${p.name} ${p.version}: ${p.licence ?? 'none given'}`).join('\n')}`);

  // Many share the very same text, so each text is printed once, under everyone it belongs to.
  const texts = new Map();
  for (const p of all) {
    const files = readdirSync(p.dir).filter((f) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(f)).sort();
    const text = files.map((f) => readFileSync(join(p.dir, f), 'utf8').replace(/\r\n/g, '\n').trim()).join('\n\n') || `${p.name} comes with no licence file. Its package.json says ${p.licence}${p.author ? `, by ${p.author}` : ''}.`;
    texts.set(text, [...(texts.get(text) ?? []), p]);
  }
  const link = (p) => String(p.home ?? '').replace(/^git\+/, '').replace(/^git:\/\//, 'https://').replace(/\.git$/, '');
  return [HEAD, '| Package | Version | Licence |', '|---|---|---|', ...all.map((p) => `| ${/^https?:/.test(link(p)) ? `[${p.name}](${link(p)})` : p.name} | ${p.version} | ${p.licence} |`),
    ...[...texts].map(([text, who]) => `\n## ${who.map((p) => p.name).join(', ')}\n\n\`\`\`\`text\n${text}\n\`\`\`\``)].join('\n') + '\n';
}
