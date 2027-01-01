import { Link } from 'wouter';
import { to } from '../../routes.ts';
import { useApp } from '../../state/hooks.ts';
import { useCan } from '../../state/ui.ts';
import { isReady } from '../crew/engines.ts';

/** Without an engine every job waits, and nothing else on the page would say why. */
export function NoEngine({ className }: { className?: string }) {
  const none = useApp((s) => !s.demo && !Object.values(s.data.engine).some(isReady)), can = useCan('admin');
  return none ? <p className={className}><span className="border-l-2 border-line-strong pl-3 text-ink-2">No engine is ready, so agents can't start. {can ? <Link href={to.start('engines')} className="text-link underline underline-offset-2">Get one going</Link> : 'Ask an admin to get one going.'}</span></p> : null;
}
