import type { Candidate, Job, Project, Task } from '@crewline/protocol';
import { createContext, useContext, useState, type RefObject } from 'react';
import type { JobTab } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import type { Focus } from './focus.ts';

/** The frozen piece of work on screen, which isn't always the newest. */
export interface Shown {
  candidate: Candidate | null;
  /** Newer work came in while somebody was deciding about this one. */
  newer: boolean;
  /** Show the newest. */
  catchUp: () => void;
}
export interface View {
  job: Job; project: Project | undefined; focus: Focus; shown: Shown; tab: JobTab; tabs: JobTab[];
  /** The reviews and results are still on their way, so nothing can be said about them yet. */
  loading: boolean;
  /** May decide and direct, not only look. */
  can: boolean;
  /** What scrolls the page. */
  scroller: RefObject<HTMLDivElement | null>;
  go: (tab: JobTab, q?: { task?: string | null; file?: string | null; run?: string | null }) => void;
  /** Turns the page to another thing in this job that waits. */
  turnTo: (decisionId: string) => void;
}
export const ViewContext = createContext<View | null>(null);
export function useView(): View {
  const v = useContext(ViewContext);
  if (!v) throw new Error('Only inside a job page');
  return v;
}

/**
 * Holds on to the candidate a person is being asked about. If newer work replaces it before they answered, the page
 * stays as it was and says so, because what they approve has to be what they read.
 */
export function useShown(task: Task | null): Shown {
  const latest = task?.candidateId ?? null;
  const [held, hold] = useState<{ taskId: string; id: string } | null>(null);
  const asked = useApp((s) => (latest ? Object.values(s.data.decision).some((d) => d.kind === 'land' && d.status === 'open' && d.candidateId === latest) : false));
  const mine = held && held.taskId === task?.id ? held.id : null;
  const answered = useApp((s) => !!mine && Object.values(s.data.decision).some((d) => d.kind === 'land' && d.status === 'answered' && d.candidateId === mine));
  if (held && (!mine || answered)) hold(null);
  else if (!mine && asked && !answered && latest && task) hold({ taskId: task.id, id: latest });
  const id = mine && !answered ? mine : latest;
  const candidate = useApp((s) => (id ? s.data.candidate[id] ?? null : null));
  return { candidate, newer: !!id && !!latest && id !== latest, catchUp: () => hold(null) };
}
