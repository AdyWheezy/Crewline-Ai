import type { Attachment, Decision, Message } from '@crewline/protocol';
import { IconPaperclip } from '@tabler/icons-react';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { fileUrl } from '../../../lib/api.ts';
import { bytes } from '../../../lib/format.ts';
import { useApp, useAppList } from '../../../state/hooks.ts';
import { Markdown } from '../../../ui/Markdown.tsx';
import { EmptyLine, Skeleton } from '../../../ui/Quiet.tsx';
import { RelativeTime } from '../../../ui/RelativeTime.tsx';
import { useView } from '../view.ts';
import { decidedLine } from '../words.ts';

type Item = { at: string; m: Message; d?: undefined } | { at: string; d: Decision; m?: undefined };
const DELIVERY: Partial<Record<NonNullable<Message['delivery']>, string>> = { queued: "Hasn't been read yet", 'next-turn': 'Will be read at the start of the next turn' };

/** Everything that was said about this job, from the first request on. Decisions are single lines in between. */
export function Talk() {
  const { job, loading, scroller } = useView(), end = useRef<HTMLDivElement>(null);
  const messages = useAppList((s) => Object.values(s.data.message).filter((m) => m.jobId === job.id)), decided = useAppList((s) => Object.values(s.data.decision).filter((d) => d.jobId === job.id && d.status === 'answered'));
  const items = useMemo(() => {
    // An answer in words is also kept as a message. It belongs to its decision, so it is shown once.
    const words = new Set(decided.map((d) => d.answer?.text?.trim()).filter(Boolean)), first = job.ask.trim();
    return [...messages.filter((m) => !(m.from.kind === 'person' && ((m.delivery === null && words.has(m.text.trim())) || m.text.trim() === first))).map((m): Item => ({ at: m.createdAt, m })), ...decided.map((d): Item => ({ at: d.answer!.at, d }))].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }, [messages, decided, job.ask]);
  const started = useRef(false);
  useLayoutEffect(() => {
    const b = scroller.current;
    if (!b) return;
    // Opens at the end, and follows new words only if you were there.
    if (!started.current || b.scrollHeight - b.clientHeight - b.scrollTop < 240) b.scrollTop = b.scrollHeight;
    if (items.length) started.current = true;
  }, [items, scroller]);
  return (
    <div className="flex max-w-190 flex-1 flex-col pt-5 pb-6">
      <Said name={null} who={job.ownerId} at={job.createdAt} text={job.ask} files={job.attachments} />
      {loading && !items.length ? <Skeleton lines={3} label="Loading the talk" /> : !items.length && <EmptyLine>Nothing else has been said yet.</EmptyLine>}
      {items.map((x) => (x.d ? <Decided key={x.d.id} d={x.d} /> : <Said key={x.m.id} name={x.m.from.name} who={x.m.from.id} kind={x.m.from.kind} at={x.at} text={x.m.text} files={x.m.attachments} note={x.m.delivery ? DELIVERY[x.m.delivery] : undefined} task={x.m.taskId} />))}
      <div ref={end} />
    </div>
  );
}
function Said({ name, who, kind = 'person', at, text, files, note, task }: { name: string | null; who: string; kind?: Message['from']['kind']; at: string; text: string; files: Attachment[]; note?: string; task?: string | null }) {
  const { focus } = useView(), me = useApp((s) => who === s.me?.id), called = useApp((s) => s.data.member[who]?.name), about = focus.tasks.length > 1 ? focus.tasks.find((t) => t.id === task)?.title : null;
  if (kind === 'system') return <div className="border-t py-2 text-ink-2"><Markdown small text={text} className="max-w-[80ch]" /><RelativeTime at={at} as="ago" className="text-small text-ink-3" /></div>;
  return (
    <article className="border-t py-3 first:border-t-0 first:pt-0">
      <p className="mb-0.5 text-small text-ink-3"><strong className="text-ui text-ink">{me ? 'You' : name ?? called ?? 'Someone'}</strong>{about && <> about “{about}”</>} <RelativeTime at={at} as="ago" className="ml-1" /></p>
      {kind === 'person' ? <p className="max-w-[72ch] whitespace-pre-line">{text}</p> : <Markdown text={text} className="max-w-[72ch]" />}
      {files.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">{files.map((f) => <li key={f.id}><File f={f} /></li>)}</ul>}
      {note && <p className="mt-1 text-small text-ink-3">{note}</p>}
    </article>
  );
}
function File({ f }: { f: Attachment }) {
  const picture = /^image\/(png|jpeg|gif|webp|avif)$/.test(f.mime), url = fileUrl(f.id);
  return picture ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={f.name} loading="lazy" className="max-h-44 max-w-full rounded-control border" /></a>
    : <a href={url} download={f.name} className="flex h-9 items-center gap-2 rounded-control border px-2.5 text-small hover:bg-hover"><IconPaperclip size={14} className="text-ink-3" />{f.name}<span className="text-ink-3">{bytes(f.size)}</span></a>;
}
function Decided({ d }: { d: Decision }) {
  const line = useApp((s) => decidedLine(s.data, d, s.me?.id)), words = d.answer?.text?.trim();
  return <div className="border-t py-2 text-small text-ink-2"><p><span className="break-words">{line}</span> <RelativeTime at={d.answer!.at} as="ago" className="ml-1 text-ink-3" /></p>{words && <p className="mt-0.5 max-w-[72ch] text-ui whitespace-pre-line text-ink">{words}</p>}</div>;
}
