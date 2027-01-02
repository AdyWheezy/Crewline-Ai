import { lazy, Suspense, useEffect, useState } from 'react';
import { remember, start } from './state/boot.ts';
import { useApp } from './state/hooks.ts';
import { noteVisible } from './state/away.ts';
import { Shell } from './features/shell/Shell.tsx';
import { linkIn } from './features/shell/link.ts';
import { ToastHost } from './ui/ToastHost.tsx';

const SignIn = lazy(() => import('./features/shell/SignIn.tsx'));
// Development only: the build drops both the page and its sample data.
const Preview = import.meta.env.DEV ? lazy(() => import('./features/preview/Preview.tsx')) : null;

export function App() {
  // A one-time link is read once and taken out of the address, so it isn't left in the history.
  const [link, setLink] = useState(linkIn);
  // A setup code is only filled in. What the server wants to know with it has to be asked first.
  const spend = link && link.kind !== 'setup';
  const [preview] = useState(() => !!Preview && (location.pathname === '/preview' || !!sessionStorage.getItem('crewline.preview')));
  const stage = useApp((s) => s.stage);

  useEffect(() => {
    if (!preview && !spend) void start();
  }, [preview, spend]);
  // A link pasted into a tab that is open already changes the address and loads nothing.
  useEffect(() => {
    const pasted = (): void => { const next = linkIn(); if (next) setLink(next); };
    addEventListener('hashchange', pasted);
    return () => removeEventListener('hashchange', pasted);
  }, []);
  useEffect(() => {
    const leaving = (): void => { noteVisible(!document.hidden); if (document.hidden) remember(); };
    document.addEventListener('visibilitychange', leaving);
    return () => document.removeEventListener('visibilitychange', leaving);
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        {spend ? <SignIn key={link.secret} link={link} onDone={() => setLink(null)} /> : preview && Preview && stage === 'opening' ? <Preview />
          : stage === 'signed-out' ? <SignIn link={link} onDone={() => { setLink(null); void start(); }} /> : stage === 'ready' ? <Shell /> : <Opening />}
      </Suspense>
      <ToastHost />
    </>
  );
}

/** Nearly always too short to see. Says something only when it isn't. */
function Opening() {
  const lost = useApp((s) => s.link === 'lost'), [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 600); return () => clearTimeout(t); }, []);
  return <main className="grid h-dvh place-items-center p-6"><p role="status" className="max-w-[44ch] text-read text-ink-2">{lost ? "Can't reach Crewline. Check that it's running. This page keeps trying." : late ? 'Opening Crewline' : ''}</p></main>;
}
