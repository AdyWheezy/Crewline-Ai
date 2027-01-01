import { useEffect } from 'react';
import { useApp } from '../../../state/hooks.ts';
import { Section } from '../../../ui/Page.tsx';
import { EmptyLine, Skeleton } from '../../../ui/Quiet.tsx';
import { RelativeTime } from '../../../ui/RelativeTime.tsx';
import { noteLooked } from '../changes/notes.ts';
import { TaskLine } from '../TaskLine.tsx';
import { useView } from '../view.ts';
import { flagFiles, flagWords } from '../words.ts';
import { Checks } from './Checks.tsx';
import { Evidence } from './Evidence.tsx';
import { SecondOpinion } from './SecondOpinion.tsx';
import { StartHere } from './StartHere.tsx';

/** What changed, what shows that it works, who else looked, and where to start reading. In that order, because the diff alone answers none of it. */
export function Review() {
  const { shown, loading, focus } = useView(), c = shown.candidate, task = focus.task;
  useEffect(() => { if (c) noteLooked(c.taskId, c.id); }, [c]);
  if (!c || !task) return <><TaskLine />{loading ? <Skeleton lines={5} label="Loading the review" /> : <EmptyLine>Nothing has been handed in yet.</EmptyLine>}</>;
  return (
    <div className="pt-5 pb-10">
      <TaskLine />
      <p className="max-w-[66ch] text-read whitespace-pre-line">{c.summary}</p>
      <WhyAsked />
      <Section title="What you asked for" className="mt-7"><Evidence candidate={c} /></Section>
      <StartHere candidate={c} />
      <Section title="Checks" about={null} className="mt-8"><Checks candidate={c} /></Section>
      <SecondOpinion candidate={c} />
      <p className="mt-8 text-small text-ink-3">Version {c.n}, handed in <RelativeTime at={c.createdAt} as="ago" />. Commit <code>{c.headSha.slice(0, 8)}</code>.</p>
    </div>
  );
}

const FlagFiles = ({ files }: { files: string[] }) => (files.length ? <>: {files.slice(0, 3).map((f, i) => <span key={f}>{i > 0 && ', '}<code className="break-all">{f}</code></span>)}{files.length > 3 && ` and ${files.length - 3} more`}</> : null);

/** Why this stopped for a person, and what the agent took for granted. */
function WhyAsked() {
  const { focus, shown } = useView(), d = focus.decision, c = shown.candidate!, flags = flagWords(c);
  const mode = useApp((s) => s.data.project[focus.task!.projectId]?.checkWith.preset);
  const parts = d?.kind === 'land' && d.candidateId === c.id ? d.detail.split('\n\n').filter((p) => p !== c.summary && !p.startsWith('Worth a look:')) : [];
  const why = parts.find((p) => p.startsWith('Why you are asked:')), assumed = parts.find((p) => p.startsWith('Assumed without an answer:'));
  // The reason is often the flag itself. Once is enough.
  const reason = why && !flags.some((f) => why.toLowerCase().includes(f.toLowerCase())) && mode !== 'everything' ? why.replace('Why you are asked: ', 'Why it waits for you: ') : null;
  if (!reason && !flags.length && !assumed) return null;
  return (
    <div className="mt-3 flex max-w-[66ch] flex-col gap-1 text-ui text-ink-2">
      {flags.length > 0 && <p><strong className="text-ink">Look closely.</strong> {c.flags.map((f, i) => <span key={f}>{flags[i]}<FlagFiles files={flagFiles(c, f)} />. </span>)}</p>}
      {reason && <p>{reason}</p>}
      {assumed && <p className="whitespace-pre-line">{assumed}</p>}
    </div>
  );
}
