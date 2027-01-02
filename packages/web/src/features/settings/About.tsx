import type { Doctor } from '@crewline/protocol';
import { useApp, useAsk } from '../../state/hooks.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CodeBlock.tsx';
import { Section } from '../../ui/Page.tsx';
import { Problem, Skeleton } from '../../ui/Quiet.tsx';
import { StateMark } from '../../ui/StateMark.tsx';
import { Item, Items } from './parts.tsx';
import { Update } from './Update.tsx';

const MARK = { ok: 'pass', warning: 'waiting', problem: 'fail' } as const, WORD = { ok: 'fine', warning: 'worth a look', problem: 'needs fixing' };
const report = (version: string, d: Doctor): string => [`Crewline ${version}`, ...d.items.map((i) => `${i.label}: ${WORD[i.state]}. ${i.detail}${i.fix ? ` ${i.fix}` : ''}`)].join('\n');

export function About() {
  const version = useApp((s) => s.version), demo = useApp((s) => s.demo), team = useApp((s) => s.edition === 'team'), admin = useCan('admin'), asked = useAsk('system.doctor', admin ? {} : null), d = asked.data;
  return (
    <>
      <Items label="About">
        <Item label="Version">{version}{demo ? ', as a demo with made-up agents' : team ? ', shared by a team' : ', for one person'}</Item>
        <Item label="Made in the open" about="Free to use, change and share under the MIT licence.">No account and no tracking. Crewline talks only to the engines and services you choose, and to the place it came from, to see whether there is a newer version.</Item>
      </Items>
      {admin && !demo && <Update />}
      {admin && <Section title="Is everything in place" className="mt-8" actions={<>{d && <CopyButton text={report(version, d)} label="Copy this report" />}<Button size="sm" busy={asked.isFetching} onClick={() => void asked.refetch()}>Check again</Button></>}>
        {asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem> : !d ? <Skeleton lines={5} /> : (
          <ul className="border-b">{d.items.toSorted((a, b) => rank(b) - rank(a)).map((i) => (
            <li key={i.id} className="grid gap-x-8 gap-y-0.5 border-t py-2.5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
              <span className="flex items-start gap-2"><StateMark mark={MARK[i.state]} className="mt-1" /><span className="font-mid">{i.label}<span className="sr-only">, {WORD[i.state]}</span></span></span>
              <span className="text-ink-2">{i.detail}{i.fix && i.state !== 'ok' && <span className="block text-ink">{i.fix}</span>}</span>
            </li>
          ))}</ul>
        )}
      </Section>}
    </>
  );
}
const rank = (i: Doctor['items'][number]): number => ['ok', 'warning', 'problem'].indexOf(i.state);
