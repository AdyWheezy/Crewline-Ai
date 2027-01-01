// The version lives in the root package.json. The packages repeat it, because npm and the running server read their own file.
// node scripts/version.mjs 2.0.1 changes all of them, and the lockfile. Without a number it says what they are.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (file) => readFileSync(join(root, file), 'utf8');
const manifests = () => ['package.json', ...readdirSync(join(root, 'packages')).map((p) => `packages/${p}/package.json`)];

export const versions = () => manifests().map((file) => ({ file, version: JSON.parse(read(file)).version }));

export function setVersion(version) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`"${version}" is not a version such as 2.0.1 or 2.1.0-beta.1.`);
  // Only the one value changes, so the way each file is laid out stays as it is.
  for (const file of manifests()) writeFileSync(join(root, file), read(file).replace(/("version":\s*")[^"]*"/, `$1${version}"`));
  const lock = JSON.parse(read('package-lock.json'));
  lock.version = version;
  for (const [path, entry] of Object.entries(lock.packages)) if (path === '' || /^packages\/[^/]+$/.test(path)) entry.version = version;
  writeFileSync(join(root, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2]) setVersion(process.argv[2]);
  for (const { file, version } of versions()) console.log(`${version}  ${file}`);
}
