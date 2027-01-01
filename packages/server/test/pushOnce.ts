import { createGit } from '../src/git/index.ts';

/** One merge in a process of its own, so a test can end it at any moment. */
const { dataDir, project, sha, base } = JSON.parse(process.argv[2]!);
const git = createGit({ dataDir, github: () => null, log: () => {} });
process.stdout.write(JSON.stringify(await git.push(project, sha, 'main', base)));
