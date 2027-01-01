import { builders, engineProblem, usable } from './building.ts';
import { attachmentParts } from './attach.ts';
import { jobRoom } from './budget.ts';
import { opKey, type Ctx } from './context.ts';
import { CREWLINE, addMessage, talk, targetOf, tasksOf } from './rows.ts';
import { runAgent } from './runs.ts';
import { clip } from './text.ts';

/** Answers a question about a job nobody is working on, by looking and never changing. */
export async function chat(ctx: Ctx, jobId: string, messageId: string, signal: AbortSignal): Promise<void> {
  const { store, s: { git } } = ctx, job = store.must('job', jobId), project = store.must('project', job.projectId), message = store.must('message', messageId), tasks = tasksOf(ctx, jobId);
  const did = store.get('agent', tasks.at(-1)?.builderId ?? ''), agent = did && usable(ctx, did) ? did : builders(ctx)[0];
  if (!agent || await engineProblem(ctx, agent)) return talk(ctx, job, null, CREWLINE, 'Nobody on the crew can answer right now. Check the engines under Crew.');
  const room = jobRoom(ctx, job, 'chat', opKey('chat', jobId));
  if (!room.ok) return talk(ctx, job, null, CREWLINE, `${room.why} Allow more to get an answer.`);
  const waiting = tasks.map((t) => store.get('candidate', t.candidateId ?? '')).filter((c) => c !== null).at(-1), landed = tasks.every((t) => t.phase === 'done');
  const folder = await git.checkout(project, waiting && !landed ? waiting.headSha : await git.sync(project, targetOf(project, job)), `chat-${job.id}`);
  try {
    const talked = store.list('message', 'jobId = ? order by id desc limit 12', jobId).reverse().filter((m) => m.id !== messageId).map((m) => `${m.from.name}: ${clip(m.text, 1500)}`).join('\n\n');
    const about = tasks.map((t) => { const c = store.get('candidate', t.candidateId ?? ''); return `- ${t.title}: ${t.phase}${c ? `. ${c.summary} Files: ${c.files.slice(0, 30).map((f) => f.path).join(', ')}` : ''}`; }).join('\n');
    const r = await runAgent(ctx, { kind: 'chat', job, agent, cwd: folder.path, access: 'read-only', remind: null,
      prompt: [{ type: 'text', text: [`# ${job.title}`, clip(job.ask, 4000), about && `What was done:\n${about}`, talked && `Said so far:\n${talked}`, `The person asks:\n${message.text}`].filter(Boolean).join('\n\n') }, ...(await attachmentParts(ctx, message.attachments))] }, signal);
    if (signal.aborted || ctx.stopping) return;
    const now = store.must('message', messageId);
    store.commit({ type: 'message.delivered', text: `${agent.name} got the message`, projectId: job.projectId, jobId }, (w) => {
      w.set('message', now, { delivery: 'delivered' });
      if (r.lastText) addMessage(w, jobId, message.taskId, { kind: 'agent', id: agent.id, name: agent.name }, ctx.s.vault.redact(r.lastText));
      else addMessage(w, jobId, null, CREWLINE, ctx.s.vault.redact(`${agent.name} couldn't answer. ${r.error ?? ''}`.trim()));
    });
  } finally { await folder.dispose().catch(() => {}); }
}
