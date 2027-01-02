import type { Connection } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { toast } from '../../state/toast.ts';
import { useCan } from '../../state/ui.ts';
import { Button } from '../../ui/Button.tsx';
import { confirm } from '../../ui/confirm.ts';
import { RelativeTime } from '../../ui/RelativeTime.tsx';
import { StateMark } from '../../ui/StateMark.tsx';
import { address } from '../crew/engines.ts';
import { KeyForm } from './KeyForm.tsx';
import { KEYS, type KeyKind } from './keys.ts';

/** Every service there can be a key for, and the ones there is. A key never comes back to this page. */
export function Keys() {
  const rows = useApp((s) => s.data.connection), owner = useCan('owner'), demo = useApp((s) => s.demo), all = Object.values(rows), servers = all.filter((c) => c.kind === 'openai-compatible');
  return (
    <section aria-label="Keys">
      <p className="mb-4 max-w-[66ch] text-ink-2">You may not need any. Engines use their own sign-in on this server. {demo ? 'The demo takes no keys.' : !owner ? 'Only the owner can change these.' : 'Keys are stored encrypted, and only their last characters are ever shown.'}</p>
      <ul className="border-b">
        {(['github', 'anthropic', 'openai', 'google'] as const).map((kind) => <KeyRow key={kind} kind={kind} row={all.find((c) => c.kind === kind)} can={owner && !demo} />)}
        {servers.map((c) => <KeyRow key={c.id} kind={c.kind} row={c} can={owner && !demo} />)}
      </ul>
    </section>
  );
}

function KeyRow({ kind, row: c, can }: { kind: KeyKind; row: Connection | undefined; can: boolean }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), about = KEYS[kind], server = kind === 'openai-compatible', name = server && c ? c.label : about.name;
  const test = async (): Promise<void> => { setBusy(true); const r = await act('connection.test', { id: c!.id }); setBusy(false); if (r.ok && r.value.ok) toast(`The ${name} key works`); };
  const forget = async (): Promise<void> => {
    if (await confirm({ title: `Forget the ${name} key?`, about: kind === 'github' ? 'Crewline can then no longer reach private repositories or open pull requests.' : 'What uses it falls back to its own sign-in, or stops.', yes: 'Forget it', danger: true })) void act('connection.remove', { id: c!.id });
  };
  return (
    <li className="border-t py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="flex flex-wrap items-center gap-x-3 text-ui font-mid">{name}{c && <span className="inline-flex items-center gap-1.5 font-normal text-ink-2"><StateMark mark={c.ok === null ? 'waiting' : c.ok ? 'pass' : 'fail'} />{c.ok === null ? 'Not tested' : c.ok ? 'Works' : 'Refused'}</span>}</h3>
          <p className="text-small text-ink-3">{c ? <>{c.hint ? `Ends in ${c.hint.replace(/^\W+/, '')}` : 'Stored'}{server && c.baseUrl && `, for ${address(c.baseUrl)}`}{c.checkedAt && <>. Tested <RelativeTime at={c.checkedAt} as="ago" /></>}</> : about.about}</p>
          {c?.problem && <p className="mt-0.5 text-small text-fail">{c.problem}</p>}
        </div>
        {can && !open && <span className="flex gap-1.5">{c ? <><Button size="sm" busy={busy} onClick={() => void test()}>Test</Button>{!server && <Button size="sm" onClick={() => setOpen(true)}>Replace</Button>}<Button size="sm" look="quiet" onClick={() => void forget()}>Forget</Button></> : <Button size="sm" onClick={() => setOpen(true)}>Add a key</Button>}</span>}
      </div>
      {open && <div className="mt-2"><KeyForm kind={kind} replace={!!c} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} /></div>}
    </li>
  );
}
