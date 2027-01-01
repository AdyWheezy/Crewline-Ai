import { IconX } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { cx } from '../lib/cx.ts';
import { dismiss, toasts, type Toast } from '../state/toast.ts';

/** Short messages at the bottom. They wait while the pointer or the keyboard is on them, so Undo can't slip away. */
export function ToastHost() {
  const items = useStore(toasts, (s) => s.items);
  const [held, setHeld] = useState(false);
  return (
    <div role="region" aria-label="Messages" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-60 flex flex-col items-center gap-2 p-4 lg:items-start lg:px-5 pb-[calc(--spacing(4)+var(--bottom-bar,0px)+var(--foot,0px)+env(safe-area-inset-bottom))]">
      <div role="status" aria-live="polite" className="contents">{items.map((t) => <One key={t.id} toast={t} held={held} />)}</div>
    </div>
  );
}
function One({ toast: t, held }: { toast: Toast; held: boolean }) {
  const left = useRef(t.action ? 8000 : t.tone === 'problem' ? 7000 : 4000);
  useEffect(() => {
    if (held) return;
    const from = Date.now(), timer = setTimeout(() => dismiss(t.id), left.current);
    return () => { clearTimeout(timer); left.current = Math.max(1500, left.current - (Date.now() - from)); };
  }, [held, t.id]);
  return (
    <div className={cx('pointer-events-auto flex max-w-lg items-center gap-1 rounded-menu bg-act py-1 pr-1 pl-4 text-ui text-act-ink shadow-menu transition-[opacity,translate] duration-140 starting:translate-y-2 starting:opacity-0')}>
      <span className="py-1.5">{t.text}</span>
      {t.action && <button type="button" className="ml-2 rounded-control px-2.5 py-1.5 font-strong underline underline-offset-2 hover:opacity-80 focus-visible:outline-current pointer-coarse:min-h-11" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
      <button type="button" aria-label="Close" className="inline-flex size-8 items-center justify-center rounded-control opacity-70 hover:opacity-100 focus-visible:outline-current pointer-coarse:size-11" onClick={() => dismiss(t.id)}><IconX size={16} /></button>
    </div>
  );
}
