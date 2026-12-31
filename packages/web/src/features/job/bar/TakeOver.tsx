import { useAsk } from '../../../state/hooks.ts';
import { CodeBlock } from '../../../ui/CodeBlock.tsx';
import { Dialog } from '../../../ui/Dialog.tsx';
import { Problem, Skeleton } from '../../../ui/Quiet.tsx';

/** The exact commands to carry on by hand. */
export function TakeOver({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const asked = useAsk('task.checkout', { id: taskId }), how = asked.data;
  return (
    <Dialog wide open onClose={onClose} title="Take over" about="Open this work in your own copy of the project, to look at it or to finish it yourself.">
      {asked.isPending ? <Skeleton lines={2} /> : asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem> : how && (
        <div className="flex flex-col gap-4">
          {how.commands.length > 0 ? <CodeBlock text={how.commands.join('\n')} title={<span className="font-sans text-small">Run this in your copy of the project</span>} />
            : <p>This work is only on the computer that Crewline runs on, and it hasn't been pushed yet. Open Crewline there to take over.</p>}
          {how.path && <div><p className="mb-1.5">Or look at the agent's own folder. Anything you change there becomes part of its work.</p><CodeBlock text={how.path} /></div>}
          <p className="text-small text-ink-3">Crewline doesn't follow what you do in your copy. If you finish it there, choose “Leave it out” here, so it isn't merged twice.</p>
        </div>
      )}
    </Dialog>
  );
}
