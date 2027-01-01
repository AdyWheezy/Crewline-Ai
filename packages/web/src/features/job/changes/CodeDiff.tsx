import { DEFAULT_VIRTUAL_FILE_METRICS, getFiletypeFromFileName, getSingularPatch, registerCustomCSSVariableTheme, Virtualizer, type DiffLineAnnotation } from '@pierre/diffs';
import { FileDiff, VirtualizerContext } from '@pierre/diffs/react';
import { IconPlus } from '@tabler/icons-react';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { usePrefs } from '../../../state/hooks.ts';
import { bundledLanguages } from './languages.ts';

/** What the full viewer and the plain one both understand. */
export interface CodeProps {
  patch: string; split: boolean; wrap: boolean;
  /** Lines of the new file that have something written under them. */
  marked: number[]; under: (line: number) => ReactNode;
  /** Somebody wants to write about a line. `removed` is a line that is only in the old file. */
  onLine?: (line: number, removed: boolean) => void;
}
export interface StageProps { scroller: RefObject<HTMLElement | null>; children: ReactNode }

/** Only the parts of long changes that are on screen are drawn. */
export function Stage({ scroller, children }: StageProps) {
  const [virtual] = useState(() => new Virtualizer({ overscrollSize: 800 })), box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { virtual.setup(scroller.current!, box.current!); return () => virtual.cleanUp(); }, [virtual, scroller]);
  return <VirtualizerContext value={virtual}><div ref={box}>{children}</div></VirtualizerContext>;
}

registerCustomCSSVariableTheme('crewline', {}, false);
/**
 * Colours for code follow the app's own, and there are only three more: on a red or green line, a rainbow says nothing.
 * They reach 4.5:1 on the sheet and on both washes.
 */
const LOOK = {
  '--diffs-font-family': 'var(--font-mono)', '--diffs-font-size': '12.5px', '--diffs-line-height': '20px', '--diffs-font-features': '"liga" 0', '--diffs-tab-size': '4',
  '--diffs-foreground': 'var(--ink)', '--diffs-background': 'var(--sheet)', '--diffs-token-comment': 'color-mix(in oklab, var(--ink-3) 65%, var(--ink))', '--diffs-token-punctuation': 'var(--ink-2)', '--diffs-token-parameter': 'var(--ink)',
  '--diffs-token-keyword': 'light-dark(#6a3a8c, #cdaaf0)', '--diffs-token-string': 'light-dark(#74460b, #e6bd85)', '--diffs-token-string-expression': 'light-dark(#74460b, #e6bd85)', '--diffs-token-constant': 'light-dark(#74460b, #e6bd85)',
  '--diffs-token-function': 'light-dark(#0e566b, #8fcbdd)', '--diffs-token-link': 'light-dark(#0e566b, #8fcbdd)',
  '--diffs-bg-context-override': 'var(--sheet)', '--diffs-bg-context-gutter-override': 'var(--sheet)', '--diffs-bg-separator-override': 'var(--sunk)', '--diffs-bg-buffer-override': 'var(--sunk)', '--diffs-fg-number-override': 'var(--ink-3)',
  '--diffs-bg-addition-override': 'light-dark(var(--pass), color-mix(in oklab, var(--pass) 60%, var(--sheet)))', '--diffs-bg-addition-emphasis-override': 'color-mix(in oklab, var(--pass) 13%, transparent)', '--diffs-fg-number-addition-override': 'var(--pass)', '--diffs-addition-color-override': 'var(--pass)',
  '--diffs-bg-deletion-override': 'light-dark(var(--fail), color-mix(in oklab, var(--fail) 60%, var(--sheet)))', '--diffs-bg-deletion-emphasis-override': 'color-mix(in oklab, var(--fail) 13%, transparent)', '--diffs-fg-number-deletion-override': 'var(--fail)', '--diffs-deletion-color-override': 'var(--fail)',
  '--diffs-modified-color-override': 'var(--link)', '--diffs-bg-hover-override': 'var(--hover)', '--diffs-gap-block': '4px',
} as CSSProperties;

/** A finger needs 24 pixels to press a line number. The viewer has to know, because it works out what is on screen from it. */
const TOUCH = matchMedia('(pointer: coarse)').matches, LINE = TOUCH ? 24 : 20, METRICS = { ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight: LINE };

/** Asking for a language that isn't there is an error, and would cost the whole file its viewer. */
const plainIfUnknown = (file: ReturnType<typeof getSingularPatch>): typeof file => (Object.hasOwn(bundledLanguages, file.lang ?? getFiletypeFromFileName(file.name)) ? file : { ...file, lang: 'text' });

/** One changed file, with the colours of its language. Its header is ours, so this draws only the code. */
export default function CodeDiff({ patch, split, wrap, marked, under, onLine }: CodeProps) {
  const theme = usePrefs((p) => p.theme), file = useMemo(() => plainIfUnknown(getSingularPatch(patch)), [patch]);
  const notes = useMemo(() => marked.map((lineNumber): DiffLineAnnotation<number> => ({ side: 'additions', lineNumber, metadata: lineNumber })), [marked]);
  // Read when a line is pressed, so a new function doesn't make the viewer draw everything again.
  const press = useRef(onLine);
  press.current = onLine;
  const can = !!onLine;
  // A theme made of variables counts as a dark one, so without this the light page gets the dark colours.
  const style = useMemo(() => ({ ...LOOK, '--diffs-line-height': `${LINE}px`, colorScheme: theme === 'system' ? 'light dark' : theme }), [theme]);
  const options = useMemo(() => ({
    theme: 'crewline', themeType: theme, preferredHighlighter: 'shiki-js' as const, disableFileHeader: true, diffStyle: split ? 'split' as const : 'unified' as const, overflow: wrap ? 'wrap' as const : 'scroll' as const,
    diffIndicators: 'classic' as const, hunkSeparators: 'simple' as const, lineDiffType: 'word-alt' as const, ...(can ? {
      enableGutterUtility: true,
      onLineNumberClick: (r: { lineNumber: number; annotationSide: string }) => press.current?.(r.lineNumber, r.annotationSide === 'deletions'),
    } : {}),
  }), [theme, split, wrap, can]);
  return <FileDiff<number> fileDiff={file} metrics={METRICS} options={options} lineAnnotations={notes} renderAnnotation={(a) => under(a.metadata)} renderGutterUtility={onLine && ((line) => <Plus onClick={() => { const at = line(); if (at) onLine(at.lineNumber, at.side === 'deletions'); }} />)} style={style} className="block" />;
}
/** Shows up beside the line under the mouse. With a finger or the keyboard there is the button for the whole file, and the line numbers. */
const Plus = ({ onClick }: { onClick: () => void }) => <button type="button" aria-label="Write a note on this line" onClick={onClick} className="relative mr-[-0.6ch] flex size-5 items-center justify-center rounded-control bg-act text-act-ink pointer-coarse:after:absolute pointer-coarse:after:-inset-3 pointer-coarse:after:content-['']"><IconPlus size={14} /></button>;
