import type { Role } from '@crewline/protocol';

export const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export const ROLES: Record<Role, { name: string; about: string }> = {
  owner: { name: 'Owner', about: 'Also sets up engines and keys, because those run programs on the server' },
  admin: { name: 'Admin', about: 'Also changes projects, checks, agents and people' },
  member: { name: 'Member', about: 'Asks for work, answers, and approves merges' },
  viewer: { name: 'Viewer', about: 'Sees everything, and changes nothing' },
};
type Given = Exclude<Role, 'owner'>;
/** The roles this person can hand out: always below their own. */
export const given = (mine: Role): Given[] => (['admin', 'member', 'viewer'] as const).filter((r) => RANK[r] < RANK[mine]);
