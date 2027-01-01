const known = new Map<string, RegExp | null>();

/**
 * A small glob: `*` stays inside a folder, `**` crosses folders, `{a,b}` is either. A bare name matches in any folder.
 * Large and small letters are the same, because they are on many disks.
 */
export function matches(glob: string, path: string): boolean {
  const at = path.replaceAll('\\', '/').replace(/^\.\//, '');
  let test = known.get(glob);
  if (test === undefined) { if (known.size > 2000) known.clear(); known.set(glob, (test = compile(glob))); }
  return Boolean(test && (test.test(at) || (!/[\\/]/.test(glob.replace(/^\.?[\\/]/, '')) && test.test(at.split('/').at(-1)!))));
}
function compile(glob: string): RegExp | null {
  const clean = glob.replaceAll('\\', '/').replace(/^\.?\//, '').replace(/\/$/, '/**');
  let re = '', depth = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (c === '*' && clean[i + 1] === '*') { i++; if (clean[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') { depth++; re += '(?:'; }
    else if (c === '}' && depth) { depth--; re += ')'; }
    else if (c === ',' && depth) re += '|';
    else re += c.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  }
  return depth ? null : new RegExp(`^${re}$`, 'i');
}
export const matchesAny = (globs: readonly string[], path: string): boolean => globs.some((g) => matches(g, path));
export const isGlob = (path: string): boolean => /[*?{]/.test(path) || path.endsWith('/');

/** What a project starts with, and what counts while it names no test paths of its own. */
export const TEST_PATHS = ['**/{test,tests,__tests__,spec,specs}/**', '**/*.{test,tests}/**', '*.{test,tests,spec}.*', '*_{test,tests,spec}.*', 'test_*.py', '*{test,tests,spec}.{java,kt,scala,groovy,cs,fs,vb,php,swift}'];
/** What tests compare with. Changing that changes the test, wherever a project keeps it. */
const EXPECTED = ['**/{__snapshots__,__image_snapshots__,testdata}/**', '*.{snap,ambr,golden}', '*.{approved,verified}.*'];
export const isTest = (testPaths: readonly string[], path: string): boolean => matchesAny(testPaths.length ? testPaths : TEST_PATHS, path) || matchesAny(EXPECTED, path);
