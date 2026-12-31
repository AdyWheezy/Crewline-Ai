import type { Engine } from '@crewline/protocol';
import { useState } from 'react';
import { act } from '../../state/act.ts';
import { useApp } from '../../state/hooks.ts';
import { engineOf } from '../../state/select.ts';
import { Button } from '../../ui/Button.tsx';
import { Sheet } from '../../ui/Dialog.tsx';
import { Problem } from '../../ui/Quiet.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { saveKey, wrongKey } from '../settings/keys.ts';
import { Command, Options } from '../settings/parts.tsx';
import { address, isBroken } from './engines.ts';
import { CheckAgain, Fix } from './EngineRow.tsx';
import { Tested } from './Tested.tsx';

const KINDS = [
  { value: 'ollama', label: 'Ollama', hint: 'Usually at port 11434', url: 'http://localhost:11434/v1' },
  { value: 'lmstudio', label: 'LM Studio', hint: 'Usually at port 1234. Start its server first', url: 'http://localhost:1234/v1' },
  { value: 'other', label: 'Another address', hint: 'Any service that works like the OpenAI API: vLLM, llama.cpp, a gateway or a hosted one', url: '' },
] as const;
type Kind = (typeof KINDS)[number]['value'];

/** Models on your own computer, or behind any OpenAI-style address. OpenCode does the work with them, because a model alone can't edit files. */
export function ModelServerSheet({ onClose, onAgent }: { onClose: () => void; onAgent: (engine: string, model?: string) => void }) {
  const opencode = useApp((s) => engineOf(s.data, 'opencode')), [had] = useState(opencode?.config.baseUrl);
  const [kind, setKind] = useState<Kind>(() => (had ? KINDS.find((k) => k.url === had)?.value ?? 'other' : 'ollama')), [url, setUrl] = useState(had ?? KINDS[0].url), [key, setKey] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: 'url' | 'key' | null; text: string } | null>(null), [result, setResult] = useState<Engine | null>(null);
  const choose = (next: Kind): void => { setKind(next); setUrl(KINDS.find((k) => k.value === next)!.url || (kind === 'other' ? url : '')); setResult(null); setError(null); };
  const test = async (): Promise<void> => {
    const at = url.trim().replace(/\/+$/, '');
    if (!URL.canParse(at) || !/^https?:/.test(at)) return setError({ field: 'url', text: 'Enter a whole address, for example http://localhost:11434/v1.' });
    setBusy(true); setError(null); setResult(null);
    try {
      if (key.trim()) {
        const wrong = wrongKey('openai-compatible', key);
        if (wrong) return setError({ field: 'key', text: wrong });
        const saved = await saveKey('openai-compatible', key, { baseUrl: at, label: address(at) });
        if (!saved.ok || saved.value.problem) return setError({ field: 'key', text: saved.ok ? saved.value.problem! : saved.error.message });
        setKey('');
      }
      const r = await act('engine.save', { engine: 'opencode', enabled: true, baseUrl: at, provider: 'openai-compatible' }, { quiet: true });
      if (!r.ok) return setError({ field: r.error.field === 'baseUrl' ? 'url' : null, text: r.error.message });
      setResult(r.value);
    } finally { setBusy(false); }
  };
  const installed = !!opencode?.probe?.installed, works = !!result && !isBroken(result) && result.probe!.models.length > 0;
  return (
    <Sheet open onClose={onClose} title="Add a model server" about="Use a model on your own computer, or any address that works like the OpenAI API." footer={works
      ? <><Button onClick={onClose}>Done</Button><Button look="main" onClick={() => onAgent('opencode', result!.probe!.models[0]?.id)}>Add an agent that uses it</Button></>
      : <><Button look="quiet" onClick={onClose}>Cancel</Button><Button look="main" busy={busy} why={installed ? null : 'Install OpenCode first'} onClick={() => void test()}>Save and test</Button></>}>
      {!installed && opencode && (
        <div className="mb-5 border-b pb-5">
          <h3 className="font-mid">First, OpenCode</h3>
          <p className="mt-1 text-ink-2">A model only answers. OpenCode is the free program that reads and edits files with it.</p>
          <Fix engine={{ ...opencode, setup: { ...opencode.setup, signIn: undefined } }} />
          <div className="mt-3"><CheckAgain engine={opencode} /></div>
        </div>
      )}
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); if (installed && !busy) void test(); }}>
        <div><p aria-hidden className="mb-1 font-mid">Where is it?</p><Options label="Where is it?" value={kind} onChange={choose} choices={KINDS} /></div>
        <TextField label="Address" value={url} mono spellCheck={false} inputMode="url" autoComplete="off" onChange={(e) => { setUrl(e.target.value); setResult(null); }} error={error?.field === 'url' ? error.text : null} placeholder="https://models.example.com/v1"
          hint="As seen from where Crewline runs. In a container, localhost is the container itself." />
        {kind === 'other' && <TextField label="Key" value={key} type="password" autoComplete="off" mono onChange={(e) => setKey(e.target.value)} error={error?.field === 'key' ? error.text : null} hint="Only if it asks for one. Stored encrypted, and sent to this address only." />}
        {error && !error.field && <Problem>{error.text}</Problem>}
        {result && <Tested engine={result} />}
        {kind === 'ollama' && !result && <div className="text-small text-ink-2"><p className="mb-1.5">Agents need room to think. Ollama gives models little of it unless you start it like this:</p><Command text="OLLAMA_CONTEXT_LENGTH=64000 ollama serve" /><p className="mt-1.5">On Windows, set that as an environment variable and start Ollama again.</p></div>}
        <p className="text-small text-ink-3">Small models are fine for short, clear tasks. For larger work, pick the largest one your computer runs well.{had && ' Saving replaces the address that is used now.'}</p>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}
