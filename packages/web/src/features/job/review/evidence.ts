import { evidence, resultsFor, type Candidate, type CheckResult, type EvidenceRow, type Review } from '@crewline/protocol';
import { useMemo } from 'react';
import { useApp, useAppList } from '../../../state/hooks.ts';
import { resultsByTask } from '../../../state/select.ts';

const NONE: never[] = [];
export const useResults = (taskId: string | undefined): CheckResult[] => useApp((s) => (taskId ? resultsByTask(s.data)[taskId] ?? NONE : NONE));
/** The reviews of one candidate, newest first. */
export const useReviews = (candidateId: string | undefined): Review[] => useAppList((s) => (candidateId ? Object.values(s.data.review).filter((r) => r.candidateId === candidateId).sort((a, b) => b.round - a.round) : NONE));

/** What shows that each thing works. The rules are in the protocol, so the server and this page can't disagree. */
export function useEvidence(c: Candidate | null): EvidenceRow[] {
  const contract = useApp((s) => (c ? s.data.task[c.taskId]?.contract : undefined)), project = useApp((s) => (c ? s.data.project[s.data.job[c.jobId]?.projectId ?? ''] : undefined)), checks = project?.checks, tests = project?.testPaths;
  const results = useResults(c?.taskId), reviews = useReviews(c?.id);
  return useMemo(() => (c && contract && checks ? evidence(contract, c, checks, results, reviews, tests) : NONE), [c, contract, checks, results, reviews, tests]);
}
/** The latest result of each check for exactly this work. */
export function useOwnResults(c: Candidate | null): Map<string, CheckResult> {
  const checks = useApp((s) => (c ? s.data.project[s.data.job[c.jobId]?.projectId ?? '']?.checks : undefined)), results = useResults(c?.taskId);
  return useMemo(() => (c && checks ? resultsFor(c, checks, results) : new Map()), [c, checks, results]);
}
