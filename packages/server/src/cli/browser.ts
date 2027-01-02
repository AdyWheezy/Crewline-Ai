import { spawn } from 'node:child_process';

/** Whether there is likely to be somebody at a screen on this computer. */
export const hasScreen = (env = process.env, platform: string = process.platform): boolean =>
  !env.CI && !env.SSH_CONNECTION && (platform === 'win32' || platform === 'darwin' || !!(env.DISPLAY || env.WAYLAND_DISPLAY));

/** Opens a page in the usual browser. Not being able to is fine: the address is printed too. */
export function openBrowser(url: string): void {
  const [file, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] as const : process.platform === 'darwin' ? ['open', [url]] as const : ['xdg-open', [url]] as const;
  try { spawn(file, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref(); } catch { /* the address is printed */ }
}
