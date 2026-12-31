import { Dialog as Base } from '@base-ui/react/dialog';
import { IconX } from '@tabler/icons-react';
import type { ReactNode, RefObject } from 'react';
import { cx } from '../lib/cx.ts';

export interface DialogProps {
  open: boolean; onClose: () => void; title: string; about?: ReactNode; children?: ReactNode;
  /** The buttons, the main one last. */
  footer?: ReactNode; wide?: boolean; focus?: RefObject<HTMLElement | null>;
}
/** On the same level as what it belongs to, so a question asked from a sheet also covers that sheet. */
const SHADE = 'fixed inset-0 z-50 bg-shade transition-opacity duration-140 data-ending-style:opacity-0 data-starting-style:opacity-0';
const Close = () => <Base.Close aria-label="Close" className="inline-flex size-9 shrink-0 items-center justify-center rounded-control text-ink-2 hover:bg-hover hover:text-ink pointer-coarse:size-11"><IconX size={18} /></Base.Close>;

/** In the middle of the screen. At the bottom on a phone, where a thumb reaches it. */
export function Dialog({ open, onClose, title, about, children, footer, wide, focus }: DialogProps) {
  return (
    <Base.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Base.Portal>
        <Base.Backdrop className={SHADE} />
        <Base.Viewport className="fixed inset-0 z-50 grid items-end sm:place-items-center sm:p-6">
          <Base.Popup initialFocus={focus} className={cx('pop flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-menu border bg-raised shadow-menu outline-none sm:max-h-[84dvh] sm:rounded-menu', wide ? 'sm:max-w-2xl' : 'sm:max-w-md')}>
            <div className="flex items-start gap-4 pt-4 pr-3 pl-5">
              <div className="min-w-0 flex-1 pt-1.5">
                <Base.Title className="text-read font-strong">{title}</Base.Title>
                {about && <Base.Description render={<div />} className="mt-1 text-ui text-ink-2">{about}</Base.Description>}
              </div>
              <Close />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-5">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3 pb-[max(--spacing(3),env(safe-area-inset-bottom))]">{footer}</div>}
          </Base.Popup>
        </Base.Viewport>
      </Base.Portal>
    </Base.Root>
  );
}
/** From the right edge, for something to read beside the page. The whole width on a phone. */
export function Sheet({ open, onClose, title, about, children, footer }: Omit<DialogProps, 'wide' | 'focus'>) {
  return (
    <Base.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Base.Portal>
        <Base.Backdrop className={SHADE} />
        <Base.Popup className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l bg-raised shadow-menu outline-none transition-transform duration-140 data-ending-style:translate-x-8 data-ending-style:opacity-0 data-starting-style:translate-x-8 data-starting-style:opacity-0 sm:max-w-lg">
          <div className="flex items-start gap-4 border-b py-3 pr-3 pl-5">
            <div className="min-w-0 flex-1 pt-1.5">
              <Base.Title className="text-read font-strong">{title}</Base.Title>
              {about && <Base.Description render={<div />} className="mt-1 text-small text-ink-3">{about}</Base.Description>}
            </div>
            <Close />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t px-5 py-3">{footer}</div>}
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}
