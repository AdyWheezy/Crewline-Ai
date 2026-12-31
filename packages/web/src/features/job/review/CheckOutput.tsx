import type { CheckResult } from '@crewline/protocol';
import { useAsk } from '../../../state/hooks.ts';
import { CodeBlock } from '../../../ui/CodeBlock.tsx';
import { Problem, Skeleton } from '../../../ui/Quiet.tsx';
import { clean } from '../work/logLines.ts';

/** What a check printed. The end is known at once; the whole of it is asked for. */
export function CheckOutput({ result }: { result: CheckResult }) {
  const over = result.status !== 'queued' && result.status !== 'running', asked = useAsk('check.log', over ? { id: result.id } : null, { forever: true }), text = asked.data?.text ?? result.tail;
  return (
    <>
      {text ? <CodeBlock wrap text={clean(text).trim()} title={asked.data?.truncated ? <span className="font-sans text-small">The start was left out, because there was too much</span> : undefined} />
        : asked.isLoading ? <Skeleton lines={3} label="Loading the output" /> : !asked.error && <p className="text-small text-ink-3">It printed nothing.</p>}
      {asked.error && !text && <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem>}
    </>
  );
}
