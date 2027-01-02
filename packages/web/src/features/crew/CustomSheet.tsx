import type { Engine } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { app } from '../../state/store.ts';
import { Button } from '../../ui/Button.tsx';
import { Sheet } from '../../ui/Dialog.tsx';
import { Problem } from '../../ui/Quiet.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { Out } from '../settings/parts.tsx';
import { engineIdFor, isBroken, isReady, joinCommand, splitCommand } from './engines.ts';
import { Tested } from './Tested.tsx';

/** Any program that speaks the Agent Client Protocol, started with a command the owner gives. */
export function CustomSheet({ engine, onClose, onAgent }: { engine: Engine | null; onClose: () => void; onAgent: (engine: string) => void }) {
  const [name, setName] = useState(engine?.label ?? ''), [typed, setTyped] = useState(engine ? joinCommand([engine.config.command ?? '', ...(engine.config.args ?? [])]) : '');
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: 'name' | 'command' | null; text: string } | null>(null), [result, setResult] = useState<Engine | null>(null);
  const [command, ...args] = splitCommand(typed);
  const test = async (): Promise<void> => {
    if (!name.trim()) return setError({ field: 'name', text: 'Give it a name.' });
    if (!command) return setError({ field: 'command', text: 'Enter the command that starts it.' });
    setBusy(true); setError(null); setResult(null);
    // Testing again changes the one that was just made, and doesn't add another.
    const id = engine?.engine ?? result?.engine ?? engineIdFor(name, new Set(Object.values(app.getState().data.engine).map((e) => e.engine as string)));
    const r = await act('engine.save', { engine: id, enabled: true, label: name.trim(), command, args }, { quiet: true });
    setBusy(false);
    if (r.ok) setResult(r.value); else setError({ field: r.error.field === 'command' ? 'command' : r.error.field === 'label' ? 'name' : null, text: r.error.message });
  };
  const works = !!result && isReady(result) && !isBroken(result);
  return (
    <Sheet open onClose={onClose} title={engine ? engine.label : 'Add another program'} about={<>Any coding agent that speaks the <Out href="https://agentclientprotocol.com">Agent Client Protocol</Out>.</>} footer={works
      ? <><Button onClick={onClose}>Done</Button><Button look="main" onClick={() => onAgent(result!.engine)}>Add an agent that uses it</Button></>
      : <><Button look="quiet" onClick={onClose}>Cancel</Button><Button look="main" busy={busy} onClick={() => void test()}>Save and test</Button></>}>
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); if (!busy) void test(); }}>
        <TextField label="Name" value={name} maxLength={40} autoFocus={!engine} autoComplete="off" onChange={(e) => setName(e.target.value)} error={error?.field === 'name' ? error.text : null} />
        <div>
          <TextField label="Command" value={typed} mono spellCheck={false} autoComplete="off" autoCapitalize="off" placeholder="my-agent acp" onChange={(e) => { setTyped(e.target.value); }} error={error?.field === 'command' ? error.text : null}
            hint="What you would type in a terminal to start it in this mode. Put a path with spaces in quotes." />
          {args.length > 0 && <p className="mt-2 text-small text-ink-2">Starts <code>{command}</code> with {args.map((a, i) => <span key={i}>{i > 0 && ', '}<code>{a}</code></span>)}</p>}
        </div>
        <p className="border-l-2 border-line-strong pl-3 text-small text-ink-2">This program runs where Crewline runs. Add only programs you trust, and sign in to them yourself first.</p>
        {error && !error.field && <Problem>{error.text}</Problem>}
        {result && <Tested engine={result} />}
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
