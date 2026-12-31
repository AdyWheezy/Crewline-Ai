import { useNow } from '../lib/clock.ts';
import { age, ago, full, moment } from '../lib/time.ts';

const SAY = { age, ago, moment };
/** How long ago. `age` is for the end of a row, `ago` for a sentence, `moment` for when something finished. */
export function RelativeTime({ at, as = 'age', className }: { at: string; as?: keyof typeof SAY; className?: string }) {
  const text = useNow((now) => SAY[as](at, now));
  return <time dateTime={at} title={full(at)} className={className}>{text}</time>;
}
