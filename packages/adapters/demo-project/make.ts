// Makes the sample project by hand: node make.ts <empty folder>
import { createDemoProject } from './create.ts';

const folder = process.argv[2];
if (folder) console.log(`The sample project is in ${createDemoProject(folder)}`);
else { console.error('Say where to make it: node make.ts <empty folder>'); process.exitCode = 1; }
