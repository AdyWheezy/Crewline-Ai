import { count } from '../../../lib/time.ts';
import { useView } from '../view.ts';

/** When more than one thing in this job waits, a way to the next one. */
export function Others() {
  const { focus, turnTo } = useView(), next = focus.others[0];
  return next ? <> <button type="button" onClick={() => turnTo(next.id)} className="text-link underline underline-offset-2 pointer-coarse:py-2">{count(focus.others.length, 'more thing')} here {focus.others.length === 1 ? 'needs' : 'need'} you</button></> : null;
}
