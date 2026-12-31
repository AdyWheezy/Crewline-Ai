import { Switch as Base } from '@base-ui/react/switch';
import type { ReactNode } from 'react';

/** On or off, and it happens at once. The words are part of the target. */
export function Switch({ on, onChange, children, about, disabled }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; about?: ReactNode; disabled?: boolean }) {
  return (
    <label className="flex items-start gap-3 py-1.5 has-data-disabled:opacity-45 pointer-coarse:min-h-11">
      <Base.Root checked={on} onCheckedChange={onChange} disabled={disabled}
        className="relative mt-px h-4.5 w-8 shrink-0 rounded-control border border-line-strong bg-sunk p-0.5 transition-colors data-checked:border-act data-checked:bg-act">
        <Base.Thumb className="block size-3 rounded-[1px] bg-line-strong transition-transform data-checked:translate-x-3.5 data-checked:bg-act-ink" />
      </Base.Root>
      <span className="min-w-0"><span className="text-ui">{children}</span>{about && <span className="block text-small text-ink-3">{about}</span>}</span>
    </label>
  );
}
