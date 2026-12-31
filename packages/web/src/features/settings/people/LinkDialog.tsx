import { until } from '../../../lib/time.ts';
import { Button } from '../../../ui/Button.tsx';
import { CopyButton } from '../../../ui/CodeBlock.tsx';
import { Dialog } from '../../../ui/Dialog.tsx';

export interface OneLink { url: string; expiresAt: string; title: string; about: string }
/** Shown once. Whoever has the link can use it, so it is up to the person how it is sent. */
export function LinkDialog({ link, onClose }: { link: OneLink; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={link.title} about={link.about} footer={<Button look="main" onClick={onClose}>Done</Button>}>
      <div className="flex items-start gap-2 rounded-control border bg-sunk p-3"><code className="min-w-0 flex-1 break-all">{link.url}</code><CopyButton text={link.url} label="Copy the link" /></div>
      <p className="mt-3 text-small text-ink-2">It works until {until(link.expiresAt, Date.now()).replace(/^(at|on) /, '')}. Send it only to them, because it lets in whoever opens it. It isn't shown again.</p>
    </Dialog>
  );
}
