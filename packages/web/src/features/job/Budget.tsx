import { useState } from 'react';
import { usageLine } from '../../lib/format.ts';
import { act } from '../../state/act.ts';
import { Button } from '../../ui/Button.tsx';
import { Dialog } from '../../ui/Dialog.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useView } from './view.ts';

/** How much a job may use. When it gets there, it stops and asks. */
export function Budget({ onClose }: { onClose: () => void }) {
  const { job } = useView();
  const [usd, setUsd] = useState(job.budgetUsd === null ? '' : String(job.budgetUsd)), [tokens, setTokens] = useState(job.budgetTokens === null ? '' : String(job.budgetTokens)), [problem, setProblem] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const money = usd.trim() ? Number(usd.replace(',', '.')) : null, count = tokens.trim() ? Number(tokens.replace(/[\s,.]/g, '')) : null;
    if ((money !== null && !(money > 0)) || (count !== null && !(count > 0))) { setProblem('Use a number above zero, or leave it empty.'); return; }
    setBusy(true);
    const r = await act('job.budget', { id: job.id, usd: money, tokens: count === null ? null : Math.round(count) }, { quiet: true });
    setBusy(false);
    if (r.ok) onClose(); else setProblem(r.error.message);
  };
  return (
    <Dialog open onClose={onClose} title="A limit for this job" about={`When it gets there, it stops and asks you. Used so far: ${usageLine(job.usage)}.`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button look="main" busy={busy} onClick={() => void save()}>Set the limit</Button></>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <TextField label="Dollars" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} placeholder="No limit" hint="Counts only what the engine reports." />
        <TextField label="Tokens, in and out" inputMode="numeric" value={tokens} onChange={(e) => setTokens(e.target.value)} placeholder="No limit" error={problem} />
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
