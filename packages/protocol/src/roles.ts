import type { Decision, Role } from './domain.ts';

export const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** The least a person needs for one answer to a decision. Where the answer does the same as a command, that is what the command needs, so nobody gets round one by answering. */
export function roleFor(d: Pick<Decision, 'kind' | 'payload'>, option: string): Role {
  if (d.kind === 'frozen' && option === 'unfreeze') return 'admin';
  if (d.kind === 'check' && option === 'approve') return 'admin';
  // The limit for the whole crew is a setting. What one job may use is up to members.
  if (d.kind === 'budget' && option === 'more' && d.payload?.daily) return 'admin';
  return 'member';
}
export const mayChoose = (role: Role, d: Pick<Decision, 'kind' | 'payload'>, option: string): boolean => RANK[role] >= RANK[roleFor(d, option)];
