import type { Stroke } from '../../state/say.ts';
import { Strand } from '../../ui/Strand.tsx';

/** Left of the words where there is room. On a phone it runs under them, the whole width, with `main` at the edge of the screen. */
export const RowStrand = ({ strokes, fill }: { strokes: readonly Stroke[]; fill?: boolean }) =>
  fill ? <Strand strokes={strokes} width="fill" className="sm:hidden" /> : <Strand strokes={strokes} width={140} className="max-sm:hidden" />;
