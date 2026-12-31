import type { Engine } from '@crewline/protocol';
import { count } from '../../lib/time.ts';
import { StateMark } from '../../ui/StateMark.tsx';
import { Command } from '../settings/parts.tsx';
import { cannot, isBroken, isReady } from './engines.ts';

/** What came of a test: does it start, what does it offer, and what should be known before it gets work. */
export function Tested({ engine: e }: { engine: Engine }) {
  const p = e.probe, works = isReady(e) && !isBroken(e), no = p?.installed ? cannot(p.capabilities) : [];
  return (
    <section role="status" aria-label="Test result" className="rounded-control border bg-sunk p-4">
      <p className="flex items-center gap-2 font-mid"><StateMark mark={works ? 'pass' : 'fail'} />{works ? `It works${p?.models.length ? `, with ${count(p.models.length, 'model')}` : ''}` : "It doesn't work yet"}</p>
      {!!p?.models.length && <p className="mt-1 text-small text-ink-2">{p.models.slice(0, 5).map((m) => m.label).join(', ')}{p.models.length > 5 && ` and ${p.models.length - 5} more`}</p>}
      {p?.problems.map((x) => <div key={x.code} className="mt-3 text-small text-ink-2"><p>{x.message}</p>{x.fix && <Command text={x.fix} className="mt-1.5" />}</div>)}
      {!p && <p className="mt-1 text-small text-ink-2">Crewline couldn't look at it. Try again in a moment.</p>}
      {works && e.engine.startsWith('acp:') && no.length > 0 && <><p className="mt-3 text-small text-ink-2">Good to know:</p><ul className="mt-1 list-disc pl-5 text-small text-ink-2 marker:text-ink-3">{no.map((t) => <li key={t}>{t}</li>)}</ul></>}
    </section>
  );
}
