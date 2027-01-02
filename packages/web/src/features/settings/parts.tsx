import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { cx } from '../../lib/cx.ts';
import type { ApiError } from '../../lib/api.ts';
import { Button } from '../../ui/Button.tsx';
import { CopyButton } from '../../ui/CodeBlock.tsx';
import type { Choice } from '../../ui/Menu.tsx';
import { TAB, TAB_OFF, TAB_ON } from '../../ui/Tabs.tsx';
import { FIELD, Grow } from '../../ui/TextField.tsx';

export interface Place { value: string; label: string; href: string; /** Something here waits for you. */ you?: boolean }
/** The sections of a settings page: beside it on a wide screen, above it on a narrow one. Each has its own address. */
export function Sections({ items, value, label, children }: { items: readonly Place[]; value: string; label: string; children: ReactNode }) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [value]);
  return (
    <div className="lg:grid lg:grid-cols-[11rem_minmax(0,1fr)] lg:gap-10">
      <nav ref={nav} aria-label={label} className="flex gap-5 overflow-x-auto border-b max-lg:mb-5 max-sm:-mx-4 max-sm:px-4 lg:flex-col lg:gap-0 lg:overflow-visible lg:border-0 [scrollbar-width:none]">
        {items.map((t) => (
          <Link key={t.value} href={t.href} aria-current={t.value === value ? 'page' : undefined}
            className={cx(TAB, 'focus-visible:-outline-offset-2 lg:mb-0 lg:-ml-3 lg:rounded-control lg:border-0 lg:px-3', t.value === value ? cx(TAB_ON, 'lg:bg-sheet') : cx(TAB_OFF, 'lg:hover:bg-hover'))}>
            {t.label}{t.you && <span className="size-2 border border-you-ink bg-you dark:border-0"><span className="sr-only">needs you</span></span>}
          </Link>
        ))}
      </nav>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A page of things to set. The first needs no line above it. */
export const Items = ({ label, children }: { label: string; children: ReactNode }) => <section aria-label={label} className="[&>*:first-child]:border-t-0 [&>*:first-child]:pt-0">{children}</section>;

/** One thing that can be set: what it is on the left, the control on the right, and one line between it and the next. */
export function Item({ label, about, children, id, className }: { label: ReactNode; about?: ReactNode; children?: ReactNode; /** The control this labels. */ id?: string; className?: string }) {
  return (
    <div className={cx('grid gap-x-8 gap-y-2 border-t py-4 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]', className)}>
      <div className="min-w-0">{id ? <label htmlFor={id} className="font-mid">{label}</label> : <p className="font-mid">{label}</p>}{about && <p className="mt-0.5 text-small text-ink-3">{about}</p>}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

type Saved = { ok: true } | { ok: false; error: ApiError };
interface EditProps {
  label: string; about?: ReactNode; hint?: ReactNode; value: string; onSave: (text: string) => Promise<Saved>;
  /** How many rows it starts with. Without it, one line. */
  rows?: number; mono?: boolean; number?: boolean; after?: ReactNode; placeholder?: string; disabled?: boolean; required?: boolean; max?: number;
  /** Says what is wrong before asking the server. */
  check?: (text: string) => string | null;
}
/** Words that are saved on purpose. The buttons only appear once something changed, and a change made elsewhere never overwrites what you are typing. */
export function Edit({ label, about, hint, value, onSave, rows, mono, number, after, placeholder, disabled, required, max, check }: EditProps) {
  const id = useId(), [text, setText] = useState(value), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), was = useRef(value);
  useEffect(() => { setText((now) => (now === was.current ? value : now)); was.current = value; }, [value]);
  const changed = text.trim() !== value.trim();
  const save = async (): Promise<void> => {
    const next = text.trim(), wrong = required && !next ? 'This can’t be empty.' : check?.(next) ?? null;
    if (wrong) return setError(wrong);
    if (!changed) return setText(value);
    setBusy(true); setError(null);
    const r = await onSave(next);
    setBusy(false);
    if (!r.ok) setError(r.error.message);
  };
  const back = (): void => { setText(value); setError(null); };
  const field = { id, value: text, placeholder, disabled, maxLength: max, 'aria-invalid': error ? true as const : undefined, 'aria-describedby': error || hint ? `${id}-h` : undefined };
  return (
    <Item label={label} about={about} id={id}>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === 'Escape' && changed) { e.stopPropagation(); back(); } else if (rows && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}>
        {rows ? <Grow {...field} minRows={rows} maxRows={18} onChange={(e) => setText(e.target.value)} className={cx(FIELD, 'py-2', mono && 'font-mono text-code')} />
          : <span className="flex items-center gap-2"><input {...field} inputMode={number ? 'decimal' : undefined} autoComplete="off" spellCheck={mono ? false : undefined} onChange={(e) => setText(e.target.value)} className={cx(FIELD, 'h-9 pointer-coarse:h-11', number ? 'w-24' : 'w-full', mono && 'font-mono text-code')} />{after && <span className="text-ink-2">{after}</span>}</span>}
        {(error || hint) && <p id={`${id}-h`} role={error ? 'alert' : undefined} className={cx('mt-1 text-small', error ? 'text-fail' : 'text-ink-3')}>{error ?? hint}</p>}
        {(changed || busy) && <div className="mt-2 flex gap-2"><Button type="submit" size="sm" look="main" busy={busy}>Save</Button><Button size="sm" look="quiet" onClick={back}>Cancel</Button></div>}
      </form>
    </Item>
  );
}

/** One of a few, all in view, for choices that need explaining. */
export function Options<V extends string>({ value, onChange, choices, label, disabled, className }: { value: V | null; onChange: (v: V) => void; choices: readonly (Omit<Choice<V>, 'hint'> & { hint?: ReactNode })[]; label: string; disabled?: boolean; className?: string }) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className={cx('min-w-0', className)}>
      <legend className="sr-only">{label}</legend>
      {choices.map((c) => (
        <label key={c.value} className="flex items-start gap-3 rounded-control py-1.5 has-disabled:opacity-60 pointer-coarse:min-h-11 pointer-coarse:py-2.5">
          <input type="radio" name={name} value={c.value} checked={c.value === value} onChange={() => onChange(c.value)} className="mt-0.5 size-4 shrink-0 accent-act" />
          <span className="min-w-0"><span className={cx(c.value === value && 'font-mid')}>{c.label}</span>{c.hint && <span className="block text-small text-ink-3">{c.hint}</span>}</span>
        </label>
      ))}
    </fieldset>
  );
}
export const LINK = 'text-link underline underline-offset-2 pointer-coarse:py-1';
/** Opens beside Crewline, without telling the other site where the person came from. */
export const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className={LINK}>{children}</a>;
/** A command to run somewhere else, with a button to copy it that is always in view. */
export const Command = ({ text, className }: { text: string; className?: string }) => (
  <span className={cx('flex min-h-9 items-center gap-1 rounded-control border bg-sunk py-1 pr-1 pl-3', className)}><code className="min-w-0 flex-1 text-ink">{text}</code><CopyButton text={text} label="Copy the command" /></span>
);
/** One path or fact on each line. */
export const lines = (text: string): string[] => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];
