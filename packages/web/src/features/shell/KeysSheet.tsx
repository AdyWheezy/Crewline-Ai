import { useStore } from 'zustand';
import { KEYMAP } from '../../lib/keymap.ts';
import { usePrefs } from '../../state/hooks.ts';
import { setPrefs } from '../../state/prefs.ts';
import { ui } from '../../state/ui.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { Kbd } from '../../ui/Kbd.tsx';
import { Switch } from '../../ui/Switch.tsx';

export default function KeysSheet() {
  const open = useStore(ui, (s) => s.keys), on = usePrefs((p) => p.keys);
  return (
    <Dialog wide open={open} onClose={() => ui.setState({ keys: false })} title="Keys">
      <Switch on={on} onChange={(keys) => setPrefs({ keys })} about="They never fire while you write.">Single-letter keys</Switch>
      <div className="mt-4 columns-1 gap-8 sm:columns-2">
        {KEYMAP.map((g) => (
          <section key={g.title} className="mb-6 break-inside-avoid">
            <h3 className="mb-1 font-strong">{g.title}</h3>
            <dl>
              {g.keys.map(([keys, does]) => (
                <div key={does} className="flex items-center justify-between gap-4 border-t py-1.5">
                  <dt className="order-2 flex gap-1"><span className="sr-only">{keys.join(' then ')}</span>{keys.map((k) => <Kbd key={k} keys={k} />)}</dt><dd className="text-ink-2">{does}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
