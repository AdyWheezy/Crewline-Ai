/**
 * What a signed-in person may do. Crewline is for one person: the owner, who can do everything.
 * Every check on the server goes through `can`, and the browser gets the same answers (as a list of
 * permissions) only to decide what to show. Agents act with the owner's authority only when the owner
 * asked for the work; see runtime.originCan.
 */

export const ROLES = ['owner'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'workspace.write'   // post messages, create and move cards, create projects and channels
  | 'agents.talk'       // start agent work by messaging or assigning agents
  | 'agents.manage'     // add, edit, pause, remove and invite agents; stop runs
  | 'work.approve'      // approve and merge agent work
  | 'settings.manage'   // workspace settings, GitHub tokens, repository links
  | 'ops.manage';       // machines and their SSH keys; approve or deny commands the Dev-Ops agent asks to run

const ALL: Permission[] = ['workspace.write', 'agents.talk', 'agents.manage', 'work.approve', 'settings.manage', 'ops.manage'];

export const isRole = (r: unknown): r is Role => typeof r === 'string' && (ROLES as readonly string[]).includes(r);

export function can(role: string, permission: Permission): boolean {
  return isRole(role) && ALL.includes(permission);
}

export function permissionsOf(role: string): Permission[] {
  return isRole(role) ? [...ALL] : [];
}
