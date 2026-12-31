/** Puts the cursor in the ask box, when there is one on screen. */
export function focusAsk(): boolean {
  const box = document.querySelector<HTMLTextAreaElement>('[data-ask]');
  if (!box?.offsetParent) return false;
  box.focus();
  box.scrollIntoView({ block: 'nearest' });
  return true;
}
