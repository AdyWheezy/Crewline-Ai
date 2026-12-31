import type { Handlers } from '../ports.ts';
import { checkout } from './checkout.ts';
import { connections } from './connections.ts';
import { crew } from './crew.ts';
import { engines } from './engines.ts';
import { jobs } from './jobs.ts';
import { look } from './look.ts';
import { needsYou } from './needsYou.ts';
import { people } from './people.ts';
import { projects } from './projects.ts';
import { search } from './search.ts';
import type { Outside } from './shared.ts';
import { system } from './system.ts';
import { usage } from './usage.ts';

export type { Outside };
/** One handler for each command. They check, write down what was asked and wake the supervisor. The work itself is done elsewhere. */
export const createHandlers = (outside: Outside): Required<Handlers> => ({
  ...projects, ...jobs, ...checkout, ...needsYou, ...look, ...search(outside), ...usage, ...crew, ...engines, ...connections(outside), ...system, ...people(outside),
}) as Required<Handlers>;
