import { useRef, useState } from 'react';
import { useStore } from 'zustand';
import { Button } from './Button.tsx';
import { asking } from './confirm.ts';
import { Dialog } from './Dialog.tsx';

/** Shows what `confirm()` asks. Focus starts on the safe answer when the other one is hard to undo. */
export default function ConfirmHost() {
  const now = useStore(asking, (s) => s.now);
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  const no = useRef<HTMLButtonElement>(null), yes = useRef<HTMLButtonElement>(null);
  if (!last) return null;
  return (
    <Dialog open={!!now} onClose={() => now?.answer(false)} title={last.title} focus={last.danger ? no : yes} footer={<>
      <Button ref={no} onClick={() => now?.answer(false)}>Cancel</Button>
      <Button ref={yes} look={last.danger ? 'danger' : 'main'} onClick={() => now?.answer(true)}>{last.yes}</Button>
    </>}><div className="text-ui text-ink-2">{last.about}</div></Dialog>
  );
}
