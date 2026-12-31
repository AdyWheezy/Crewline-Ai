import type { Decision } from '@crewline/protocol';

export const canNotify = (): boolean => typeof Notification !== 'undefined' && Notification.permission !== 'denied';
/** Asks the browser. Call it from a click, or the browser says no by itself. */
export async function allowNotify(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  return (Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()) === 'granted';
}
/** One message for each new thing that needs you, only while the page is out of sight. The same one is never shown twice. */
export function notify(d: Decision, title: string, open: () => void): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !document.hidden) return;
  try {
    const n = new Notification(title, { body: d.title, tag: d.id, icon: '/icon.svg' });
    n.onclick = () => { window.focus(); open(); n.close(); };
  } catch { /* some phones only allow this from a service worker */ }
}
