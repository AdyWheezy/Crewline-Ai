import { IconCornerLeftUp, IconFolder, IconGitBranch } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useAsk } from '../../state/hooks.ts';
import { Button } from '../../ui/Button.tsx';
import { Dialog } from '../../ui/Dialog.tsx';
import { EmptyLine, Problem, Skeleton } from '../../ui/Quiet.tsx';

const ROW = 'flex min-h-9 w-full items-center gap-2.5 px-3 text-left hover:bg-hover pointer-coarse:min-h-11 focus-visible:-outline-offset-2';
/** Walks through the folders where Crewline runs. That is not always the computer in front of the person, so a browser's own picker can't do it. */
export function FolderPicker({ start, onPick, onClose }: { start?: string; onPick: (path: string) => void; onClose: () => void }) {
  const [path, setPath] = useState<string | undefined>(start || undefined), [lost, setLost] = useState<string | null>(null), last = useRef<string | undefined>(undefined), asked = useAsk('folders.list', path ? { path } : {}, { keep: true }), at = asked.data;
  const open = (next: string): void => { setLost(null); setPath(next); };
  // One that can't be opened leads back to the last one that could, and otherwise to the home folder.
  useEffect(() => {
    if (at && !asked.isPlaceholderData) last.current = at.path;
    if (!asked.error || path === undefined) return;
    setLost(asked.error.message);
    setPath(last.current === path ? undefined : last.current);
  }, [at, asked.isPlaceholderData, asked.error, path]);
  return (
    <Dialog open onClose={onClose} title="Choose a folder" about="These are the folders where Crewline runs. Pick one with a Git repository in it." footer={<><Button look="quiet" onClick={onClose}>Cancel</Button><Button look="main" disabled={!at} onClick={() => onPick(at!.path)}>Use this folder</Button></>}>
      {at && <p className="mb-2"><code className="text-ink-2">{at.path}</code></p>}
      {lost && <p role="alert" className="mb-2 text-fail">{lost} Choose one from here.</p>}
      {asked.error ? <Problem onRetry={() => void asked.refetch()}>{asked.error.message}</Problem> : !at ? <Skeleton /> : (
        <ul aria-label="Folders" aria-busy={asked.isFetching} className="h-72 overflow-y-auto rounded-control border bg-sheet">
          {at.parent !== null && <li><button type="button" className={ROW} onClick={() => open(at.parent!)}><IconCornerLeftUp size={16} className="text-ink-3" />One folder up</button></li>}
          {at.folders.map((f) => (
            <li key={f.path} className="flex items-center">
              <button type="button" className={ROW} onClick={() => (f.isRepo ? onPick(f.path) : open(f.path))}>{f.isRepo ? <IconGitBranch size={16} className="shrink-0" /> : <IconFolder size={16} className="shrink-0 text-ink-3" />}<span className={f.isRepo ? 'min-w-0 truncate font-mid' : 'min-w-0 truncate'}>{f.name}</span>{f.isRepo && <span className="ml-auto text-small text-ink-3">Repository</span>}</button>
            </li>
          ))}
          {!at.folders.length && <li className="px-3"><EmptyLine>No folders in here.</EmptyLine></li>}
        </ul>
      )}
    </Dialog>
  );
}
