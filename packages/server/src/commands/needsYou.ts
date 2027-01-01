import { mayChoose, roleFor, type Decision } from '@crewline/protocol';
import { Refused, type Handlers } from '../ports.ts';
import { NEEDS, actor } from './shared.ts';

type Comment = { path: string; line: number | null; text: string };
const remark = (c: Comment): string => `${c.path}${c.line === null ? '' : `, line ${c.line}`}: ${c.text}`;
const where = (d: Decision) => ({ projectId: d.projectId, jobId: d.jobId, taskId: d.taskId });

export const needsYou: Handlers = {
  /** Writes down what was chosen. The supervisor acts on the record, so an answer given just before a crash still counts. */
  'decision.answer'(s, { id, version, option, text, candidateId, comments }, by) {
    const { store } = s;
    store.tx(() => {
      const d = store.must('decision', id);
      if (d.status !== 'open') {
        const who = d.answer && (d.answer.by === by.member.id ? 'You' : store.get('member', d.answer.by)?.name ?? 'Someone');
        throw new Refused(409, who ? `${who} already answered this.` : 'This is no longer waiting for an answer.');
      }
      if (d.version !== version) throw new Refused(409, 'This changed while you were looking at it. Look again and decide.');
      const chosen = d.options.find((o) => o.id === option), words = [text, ...comments.map(remark)].filter(Boolean).join('\n\n');
      // Where words are allowed, words by themselves are an answer.
      if (!chosen && !(d.allowText && (option === 'text' || !d.options.length))) throw new Refused(422, "That isn't one of the choices.");
      if (!mayChoose(by.member.role, d, option)) throw new Refused(403, NEEDS[roleFor(d, option)]);
      if ((chosen ? chosen.needsText : true) && !words) throw new Refused(422, 'Say a few words about it first.');
      if (d.kind === 'land' && option === 'merge') {
        // The person approves the exact work they were shown, and nothing that came after it.
        const task = store.must('task', d.taskId ?? '');
        if (!candidateId || candidateId !== d.candidateId || candidateId !== task.candidateId || store.must('candidate', candidateId).voided) throw new Refused(409, 'There is newer work than the one you looked at. Look again and decide.');
      }
      const label = chosen?.label ?? 'Answered';
      store.commit({ type: 'decision.answered', text: `${label}: ${d.title}`, actor: actor(by), ...where(d) }, (w) => {
        w.set('decision', d, { status: 'answered', snoozedUntil: null, answer: { option: chosen?.id ?? 'text', text: words || null, by: by.member.id, at: store.now().toISOString() } });
        if (words && d.jobId) w.add('message', { jobId: d.jobId, taskId: d.taskId, from: { kind: 'person', id: by.member.id, name: by.member.name }, text: words, attachments: [], delivery: null });
      });
    });
    s.supervisor.wake();
    return null;
  },

  'decision.snooze'({ store }, { id, until }, by) {
    const d = store.must('decision', id);
    if (d.status !== 'open') throw new Refused(409, 'This is no longer waiting for an answer.');
    // Without a time it stays aside until something changes and the question is asked anew.
    store.commit({ type: 'decision.snoozed', text: '', actor: actor(by), ...where(d) }, (w) => w.set('decision', d, { snoozedUntil: until ?? '9999-12-31T00:00:00.000Z' }));
    return null;
  },

  'finding.waive'(s, { reviewId, findingId, reason }, by) {
    const { store } = s, review = store.must('review', reviewId), task = store.must('task', review.taskId);
    const finding = review.findings.find((f) => f.id === findingId);
    if (!finding) throw new Refused(404, 'That finding no longer exists.');
    if (review.candidateId !== task.candidateId) throw new Refused(409, 'There is newer work than this review.');
    if (finding.waivedBy) return null;
    store.commit({ type: 'finding.waived', text: `Let a finding go: ${finding.claim} Because: ${reason}`, actor: actor(by), projectId: task.projectId, jobId: task.jobId, taskId: task.id },
      (w) => w.set('review', review, { findings: review.findings.map((f) => (f === finding ? { ...f, waivedBy: by.member.id } : f)) }));
    s.supervisor.wake();
    return null;
  },
};
