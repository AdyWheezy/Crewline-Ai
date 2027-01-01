import type { AgentRole } from '@crewline/protocol';

export const ROLE: Record<AgentRole, { name: string; about: string }> = {
  builder: { name: 'Builder', about: 'Writes the code. The only role that may change files' },
  reviewer: { name: 'Reviewer', about: 'Reads finished work and looks for mistakes' },
  planner: { name: 'Planner', about: 'Splits a large request into tasks' },
};
/** The role beside a name. The first crew is named after its roles, and "Builder Builder" says nothing twice. */
export const roleBeside = (a: { name: string; role: AgentRole }): string | null => (a.name.trim().toLowerCase() === a.role ? null : ROLE[a.role].name);
