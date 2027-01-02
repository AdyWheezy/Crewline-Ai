import type { Engine } from '@crewline/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { act } from '../../state/act.ts';
import { app } from '../../state/store.ts';
import { useCan } from '../../state/ui.ts';
import { isReady } from './engines.ts';

const SOON = 5000;
/** The engines that can't work yet, and may by now. */
export const notReady = (engines: Engine[]): Engine[] => engines.filter((e) => e.enabled && e.engine !== 'demo' && !isReady(e));

/**
 * Looks at every engine that can't work yet. It starts programs but never a model, so it costs nothing. It also looks by itself
 * when somebody comes back to this page, because they were most likely away to install one or to sign in. With `opening` it does
 * so when the page opens too, if a program is here that wasn't ready.
 */
export function useLook(opening = false): { busy: boolean; looked: boolean; look: () => void } {
  const [busy, setBusy] = useState(false), [looked, setLooked] = useState(false), last = useRef(0), can = useCan('admin');
  const look = useCallback((): void => {
    const waiting = notReady(Object.values(app.getState().data.engine));
    if (!can || !waiting.length) return;
    last.current = Date.now();
    setBusy(true);
    void Promise.all(waiting.map((e) => act('engine.check', { engine: e.engine }, { quiet: true }))).finally(() => { setBusy(false); setLooked(true); });
  }, [can]);
  useEffect(() => {
    const back = (): void => { if (document.visibilityState === 'visible' && Date.now() - last.current > SOON) look(); };
    if (opening && notReady(Object.values(app.getState().data.engine)).some((e) => e.probe?.installed)) back();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [look, opening]);
  return { busy, looked, look };
}
