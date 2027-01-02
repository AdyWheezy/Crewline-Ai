/** +54 −3. Green and red as everywhere for diffs, with the signs saying the same. */
export const Size = ({ added, removed }: { added: number; removed: number }) => (
  <span className="num whitespace-nowrap">{(added > 0 || !removed) && <span className="text-pass">+{added}</span>}{removed > 0 && <span className={added > 0 ? 'ml-1.5 text-fail' : 'text-fail'}>−{removed}</span>}</span>
);
