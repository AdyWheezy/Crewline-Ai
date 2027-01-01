import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Access, PermissionRequest } from './types.ts';

export type Ruling = { do: 'allow' } | { do: 'ask' | 'refuse'; why: string };
const allow: Ruling = { do: 'allow' };
const ask = (why: string): Ruling => ({ do: 'ask', why });
const refuse = (why: string): Ruling => ({ do: 'refuse', why });

/**
 * What an agent may do without asking. This is a guard rail for honest agents, not a wall: shell text can always be
 * dressed up to look harmless. The wall is the account or container the agent runs in.
 */
export function rule(req: PermissionRequest, at: { cwd: string; access: Access }): Ruling {
  const outside = (req.paths ?? []).find((p) => !inside(at.cwd, p));
  switch (req.kind) {
    case 'read': case 'search':
      return outside ? (at.access === 'full' ? allow : ask(`It wants to read ${outside}, which is outside the project.`)) : allow;
    case 'edit':
      if (at.access === 'read-only') return refuse('This is a read-only task, so nothing may be changed.');
      return outside && at.access !== 'full' ? ask(`It wants to change ${outside}, which is outside the project.`) : allow;
    case 'execute': return command(req.command ?? req.title, at);
    // Only the start of the name counts. What the agent sends along could say anything.
    case 'mcp': return /^(mcp_+)?crewline(_|\/|:|\.)/i.test(req.title) ? allow : ask('It wants to use a tool that did not come from Crewline.');
    case 'fetch': return req.url && !/^https?:/i.test(req.url) ? ask(`It wants to open ${req.url}.`) : allow;
    case 'subagent': return outside ? ask(`It wants to use ${outside}, which is outside the project.`) : allow;
    // More access than it was given, or a tool nobody here knows. Nothing can be said about it, so a person looks at what it is.
    default: return ask('It wants something that Crewline has no rule for.');
  }
}

function inside(cwd: string, path: string): boolean {
  const at = resolve(cwd, path), of = (root: string): boolean => { const r = relative(root, at); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  return of(cwd) || of(tmpdir());
}

const START = String.raw`(?:^|[;&|(\n]\s*|\b(?:env|time|nohup|exec|command|xargs|then|do)\s+)(?:[A-Z_]+=\S*\s+)*`;
const at = (rest: string): RegExp => new RegExp(START + rest, 'i');

const NEVER: [RegExp, string][] = [
  [at(String.raw`git\s+(?:-\S+\s+(?:\S+\s+)?)*(?:push|remote\s+(?:add|set-url))\b`), 'Crewline does the merging. Commit your work and hand it in with submit.'],
  [at(String.raw`(?:gh|glab)\s+(?:pr|mr|release|repo|api|auth)\b`), 'Crewline handles the hosting side. Commit your work and hand it in with submit.'],
  [at(String.raw`(?:npm|pnpm|yarn|cargo|twine|gem|docker)\s+(?:publish|upload|push)\b`), 'Publishing is for a person to do.'],
  [at(String.raw`(?:sudo|doas|su|runas)\b`), 'Agents never act as the administrator of this computer.'],
  [at(String.raw`(?:mkfs\S*|shutdown|reboot|halt|poweroff|diskpart|format(?:\.com)?\s+[a-z]:)`), 'That would affect the whole computer.'],
];
const ASK: [RegExp, string][] = [
  [at(String.raw`(?:npm|pnpm)\s+(?:i|install|add)\b[^;&|\n]*\s(?:-g|--global)\b|${START}yarn\s+global\b`), 'It wants to install something for the whole computer.'],
  [at(String.raw`(?:apt|apt-get|yum|dnf|pacman|brew|choco|winget|scoop|snap|apk)\s+(?:\S+\s+)*(?:install|add|remove|upgrade|-S)\b`), 'It wants to install something for the whole computer.'],
  [/\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n]*\|\s*(?:ba|z|da)?(?:sh|iex|invoke-expression|python\d?|node)\b/i, 'It wants to download a script and run it at once.'],
  [/\bcurl\b[^;&|\n]*\s(?:-d|--data\S*|-F|--form\S*|-T|--upload-file|-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s+(?:POST|PUT|PATCH|DELETE))\b/i, 'It wants to send something over the network.'],
  [/\bwget\b[^;&|\n]*--(?:post|method|body)/i, 'It wants to send something over the network.'],
  [/\b(?:invoke-webrequest|invoke-restmethod|iwr|irm)\b[^;&|\n]*-method\s+(?:post|put|patch|delete)/i, 'It wants to send something over the network.'],
  [at(String.raw`(?:ssh|scp|sftp|rsync|ftp|nc|ncat|netcat|telnet)\b`), 'It wants to connect to another computer.'],
  [at(String.raw`docker\s+(?:run|exec|system|volume|compose\s+down|rm|rmi)\b`), 'It wants to change containers on this computer.'],
  [at(String.raw`(?:kubectl|terraform|pulumi|helm|aws|gcloud|az|vercel|netlify|fly|heroku|wrangler)\s`), 'It wants to reach a service outside this project.'],
  [/\bdrop\s+(?:database|schema|table)\b|\btruncate\s+table\b/i, 'It wants to delete data from a database.'],
  [at(String.raw`(?:killall|pkill|taskkill|stop-process|systemctl|launchctl|sc(?:\.exe)?\s+(?:stop|delete)|reg(?:\.exe)?\s+(?:add|delete)|crontab|schtasks)\b`), 'It wants to change what runs on this computer.'],
];
const REMOVES = /(?:^|[;&|(\s])(?:rm|rmdir|rd|del|erase|remove-item|shred|unlink|mv|move-item|chmod|chown|icacls|dd|truncate)\s/i;

function command(text: string, where: { cwd: string; access: Access }): Ruling {
  for (const [re, why] of NEVER) if (re.test(text)) return refuse(why);
  if (where.access === 'full') return allow;
  for (const [re, why] of ASK) if (re.test(text)) return ask(why);
  const away = pathsIn(text).find((p) => !inside(where.cwd, p));
  if (away && REMOVES.test(text)) return ask(`It wants to delete, move or change ${away}, which is outside the project.`);
  if (away) return ask(`It wants to use ${away}, which is outside the project.`);
  return allow;
}

/** Words in a command that name a place: absolute, in the home folder, or climbing out with "..". */
function pathsIn(text: string): string[] {
  const words = text.match(/"[^"]*"|'[^']*'|[^\s;&|()<>=]+/g) ?? [], home = process.env.HOME ?? process.env.USERPROFILE ?? '/';
  return words.map((w) => w.replace(/^["']|["']$/g, '')).flatMap((w): string[] => {
    if (/^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE)(?=$|[\\/])/i.test(w)) return [w.replace(/^[^\\/]+/, home)];
    if (/^\/dev\/(?:null|stdin|stdout|stderr|tty|fd)/.test(w) || /^\/[a-z?]{1,2}$/i.test(w) && process.platform === 'win32') return [];
    // Git Bash writes C:\ as /c/.
    if (process.platform === 'win32' && /^\/[a-z]\//i.test(w)) return [`${w[1]}:${w.slice(2)}`];
    if (/^(?:[a-z]:[\\/]|\/(?!\/)|\\\\)/i.test(w)) return /^\/(?:usr|bin|opt|etc\/(?:os-release|hosts))(?:\/|$)/.test(w) && !REMOVES.test(text) ? [] : [w];
    return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(w) ? [w] : [];
  });
}
