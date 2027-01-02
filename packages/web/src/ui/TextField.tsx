import { useCallback, useEffect, useId, useLayoutEffect, useRef, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react';
import { cx } from '../lib/cx.ts';

export const FIELD = 'rounded-control border border-line-strong bg-sheet px-3 text-ui text-ink transition-colors aria-invalid:border-fail disabled:opacity-45 focus-visible:outline-offset-0';
interface Around { label: ReactNode; /** Keeps the label for screen readers only. */ hideLabel?: boolean; hint?: ReactNode; error?: string | null }

/** The label, the hint and the error around any field. `children` gets the ids that tie them together. */
export function Field({ label, hideLabel, hint, error, className, children }: Around & { className?: string; children: (ids: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode }) {
  const id = useId(), about = error ? `${id}-e` : hint ? `${id}-h` : undefined;
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-ui font-mid'}>{label}</label>
      {children({ id, 'aria-describedby': about, ...(error ? { 'aria-invalid': true as const } : {}) })}
      {error ? <p id={`${id}-e`} role="alert" className="text-small text-fail">{error}</p> : hint ? <p id={`${id}-h`} className="text-small text-ink-3">{hint}</p> : null}
    </div>
  );
}
export function TextField({ label, hideLabel, hint, error, mono, className, ref, ...rest }: Around & { mono?: boolean; ref?: Ref<HTMLInputElement> } & Omit<InputHTMLAttributes<HTMLInputElement>, 'id'>) {
  return <Field {...{ label, hideLabel, hint, error, className }}>{(ids) => <input ref={ref} {...rest} {...ids} className={cx(FIELD, 'h-9 w-full pointer-coarse:h-11', mono && 'font-mono text-code')} />}</Field>;
}

export interface GrowProps extends TextareaHTMLAttributes<HTMLTextAreaElement> { minRows?: number; maxRows?: number; ref?: Ref<HTMLTextAreaElement> }
/** A bare textarea that is as tall as its text, up to a limit. */
export function Grow({ minRows = 1, maxRows = 12, ref, className, value, ...rest }: GrowProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const fit = useCallback((): void => {
    const el = own.current;
    if (!el?.offsetWidth) return;
    const css = getComputedStyle(el), line = parseFloat(css.lineHeight), pad = el.offsetHeight - el.clientHeight + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
    el.style.height = '0';
    const tall = el.scrollHeight + el.offsetHeight - el.clientHeight, max = maxRows * line + pad;
    el.style.height = `${Math.min(Math.max(tall, minRows * line + pad), max)}px`;
    el.style.overflowY = tall > max ? 'auto' : 'hidden';
  }, [minRows, maxRows]);
  useLayoutEffect(fit, [fit, value]);
  // Another width breaks the lines elsewhere. Inside the code viewer it has no width at all until its place is made.
  useEffect(() => {
    let width = own.current!.offsetWidth;
    const seen = new ResizeObserver(() => { const now = own.current?.offsetWidth ?? 0; if (now !== width) { width = now; fit(); } });
    seen.observe(own.current!);
    return () => seen.disconnect();
  }, [fit]);
  return <textarea dir="auto" rows={minRows} value={value} {...rest} className={cx('block w-full resize-none', className)}
    ref={(el) => { own.current = el; if (typeof ref === 'function') ref(el); else if (ref) ref.current = el; }} />;
}
export function TextArea({ label, hideLabel, hint, error, mono, className, minRows = 3, ...rest }: Around & { mono?: boolean } & Omit<GrowProps, 'id'>) {
  return <Field {...{ label, hideLabel, hint, error, className }}>{(ids) => <Grow {...rest} {...ids} minRows={minRows} className={cx(FIELD, 'py-2', mono && 'font-mono text-code')} />}</Field>;
}
