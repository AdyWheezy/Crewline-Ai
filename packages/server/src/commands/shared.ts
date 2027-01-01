import type { Engine, Role, Settings } from '@crewline/protocol';
import type { Accounts } from '../auth/accounts.ts';
import type { Caller } from '../ports.ts';
import type { Actor, Store } from '../store/store.ts';
import type { Search } from './search.ts';

/** What some handlers need beyond the services: things only the outside of the server knows. */
export interface Outside {
  accounts: Accounts; search: Search;
  /** Where people open Crewline, without a slash at the end. */
  url(): string;
  fetch: typeof fetch;
}

export const actor = (by: Caller): Actor => ({ kind: 'person', id: by.member.id, name: by.member.name });
/** What a person is told when their role isn't enough. */
export const NEEDS: Record<Role, string> = { viewer: 'Sign in first.', member: 'You can look, but not change anything here.', admin: 'Only an admin can do that.', owner: 'Only the owner can do that.' };
/** Keeps only the fields that were given, so leaving one out never clears it. */
export const given = <T extends object>(patch: T): Partial<T> => Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as Partial<T>;

export const engineRow = (store: Store, id: string): Engine | null => store.list('engine').find((e) => e.engine === id) ?? null;

export const FIRST_SETTINGS = { maxRunning: 4, maxPerProject: 3, quietMinutes: 10, dailyBudgetUsd: null, instructions: '' };
/** There is exactly one row of settings, made the first time it is needed. */
export const settings = (store: Store): Settings =>
  store.list('settings')[0] ?? store.commit({ type: 'settings.created', text: '' }, (w) => w.add('settings', FIRST_SETTINGS));
