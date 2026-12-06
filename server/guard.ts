/**
 * Which Dev-Ops commands still need the owner to approve them.
 *
 * Routine work (looking around, editing files, restarting services, running the app's own scripts,
 * docker compose, git fetch and pull) runs straight away. Three kinds of command wait for a person:
 *
 * - installing something new on the machine (system packages, global tools, new images, enabling services),
 * - opening a new connection (SSH to other hosts, new keys, git remotes, firewall, tunnels, new users),
 * - pushing or merging code outside Crewline, which would skip the review on cards.
 *
 * This reads the command text, so it is a guard rail, not a sandbox: a determined agent could hide a
 * command. Hidden forms (piping text into a shell, eval, decoding base64) are held too, every command is
 * logged with its output, and Dev-Ops is told not to work around the rules.
 */

/** Where a command starts: the beginning, after a separator or quote, or after sudo / env / timeout. */
const AT = String.raw`(?:^|[;&|({\x60'"\n]|\$\(|\b(?:do|then|else|xargs)\s)\s*(?:(?:sudo|doas)(?:\s+-\S+(?:\s+[^-\s;&|]\S*)?)*\s+|env(?:\s+\w+=\S*)+\s+|timeout\s+\S+\s+|nohup\s+|nice\s+(?:-n\s+\S+\s+)?)*`;
const cmd = (names: string, rest = String.raw`\b`) => new RegExp(AT + `(?:${names})` + rest, 'i');
const git = (sub: string) => cmd('git', String.raw`(?:\s+-\S+(?:\s+[^-\s;&|]\S*)?)*\s+(?:${sub})\b`);

const RULES: { why: string; re: RegExp }[] = [
  // Installing new things
  { why: 'installs or upgrades system packages', re: cmd('apt|apt-get|aptitude', String.raw`(?:\s+-\S+)*\s+(?:install|reinstall|upgrade|dist-upgrade|full-upgrade)\b`) },
  { why: 'installs a package file', re: cmd('dpkg', String.raw`\b[^;&|\n]*\s(?:-i|--install)\b`) },
  { why: 'installs or upgrades system packages', re: cmd('yum|dnf|microdnf|zypper', String.raw`\b[^;&|\n]*\s(?:install|upgrade|update|in)\b`) },
  { why: 'installs system packages', re: cmd('apk', String.raw`\s+(?:add|upgrade)\b`) },
  { why: 'installs system packages', re: cmd('pacman', String.raw`\s+-S`) },
  { why: 'installs software', re: cmd('snap|flatpak|brew|pipx|gem|cargo|go', String.raw`\s+install\b`) },
  { why: 'installs Python packages', re: cmd('pip|pip3|uv', String.raw`\b[^;&|\n]*\b(?:install|add)\b`) },
  { why: 'installs Python packages', re: cmd(String.raw`python3?(?:\.\d+)?`, String.raw`\s+-m\s+pip\s+install\b`) },
  { why: 'installs a package globally', re: cmd('npm|pnpm|yarn|bun', String.raw`\b[^;&|\n]*\s(?:-g|--global|global)\b`) },
  // --no-save leaves package.json alone (for example a test tool inside a throwaway container).
  { why: 'adds a new package to the project', re: cmd('npm|pnpm|bun', String.raw`(?![^;&|\n]*\s--no-save\b)\s+(?:i|install|add)(?:\s+-\S+)*\s+[^-\s;&|]`) },
  { why: 'adds a new package to the project', re: cmd('yarn', String.raw`\s+add\b`) },
  { why: 'adds a new package to the project', re: cmd('composer', String.raw`\s+(?:require|global)\b`) },
  { why: 'downloads a new container image or plugin', re: cmd('docker', String.raw`\s+(?:pull|plugin\s+install)\b`) },
  { why: 'installs software built from source', re: cmd('make', String.raw`\b[^;&|\n]*\sinstall\b`) },
  { why: 'sets a service to start on boot', re: cmd('systemctl', String.raw`\b[^;&|\n]*\senable\b`) },
  { why: 'downloads a script and runs it', re: /\b(?:curl|wget)\b[^;&\n]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/i },
  { why: 'downloads a script and runs it', re: /\b(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*["']?\$\(\s*(?:curl|wget)\b/i },
  { why: 'downloads a script and runs it', re: /(?:\bsh|\bbash|\bsource|^\.|\s\.)\s+<\(\s*(?:curl|wget)\b/i },
  // Hidden commands
  { why: 'feeds text into a shell, so the real command is hidden', re: /\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b(?!\s+-[nc]\b)/i },
  { why: 'runs text built at run time (eval), so the real command is hidden', re: cmd('eval') },
  { why: 'decodes hidden content (base64)', re: /\bbase64\s+(?:-\w*d\w*|--decode)\b/i },
  // New connections
  { why: 'connects to another machine', re: cmd('ssh|scp|sftp|ssh-copy-id|sshpass|mosh|telnet|autossh') },
  { why: 'copies to or from another machine', re: cmd('rsync', String.raw`\b[^;&|\n]*\s[\w.@-]+:`) },
  { why: 'changes SSH keys or trusted hosts', re: /authorized_keys|known_hosts|\/etc\/ssh\b/i },
  { why: 'creates SSH keys', re: cmd('ssh-keygen') },
  { why: 'adds or changes a git remote', re: git(String.raw`remote\s+(?:add|set-url)`) },
  { why: 'clones a repository from somewhere new', re: git('clone') },
  { why: 'pushes code outside Crewline, which skips review', re: git('push') },
  { why: 'merges or approves a pull request outside Crewline, which skips review', re: cmd('gh', String.raw`\s+(?:pr\s+(?:merge|review)|auth|ssh-key|secret|repo\s+create)\b`) },
  { why: 'changes the firewall', re: cmd('ufw', String.raw`\s+(?:allow|deny|reject|limit|enable|disable|delete|insert|route|reset)\b`) },
  { why: 'changes the firewall', re: cmd('iptables|ip6tables', String.raw`\b[^;&|\n]*\s(?:-[AIDRFXNPEZ]\b|--(?:append|insert|delete|replace|flush|delete-chain|new-chain|policy|rename-chain|zero)\b)`) },
  { why: 'changes the firewall', re: cmd('iptables-restore|ip6tables-restore|iptables-apply') },
  { why: 'changes the firewall', re: cmd('nft', String.raw`\s+(?:-\S+\s+)*(?:add|insert|delete|flush|replace|create|destroy|-f)\b`) },
  { why: 'changes the firewall', re: cmd('firewall-cmd', String.raw`\b[^;&|\n]*--(?:add|remove|set|new|delete|reload|permanent)`) },
  { why: 'opens a tunnel or VPN', re: cmd('cloudflared', String.raw`(?:\s+-\S+)*\s+(?:tunnel|service|access|login)\b`) },
  { why: 'opens a tunnel or VPN', re: cmd('tailscale', String.raw`\s+(?:up|login|serve|funnel|set|ssh)\b`) },
  { why: 'opens a tunnel or VPN', re: cmd('wg', String.raw`\s+(?:set|setconf|addconf)\b`) },
  { why: 'opens a tunnel or VPN', re: cmd('wg-quick', String.raw`\s+up\b`) },
  { why: 'opens a tunnel or VPN', re: cmd('ngrok|openvpn|zerotier-cli|frpc|tailscaled') },
  { why: 'opens a network listener or raw connection', re: cmd('nc|ncat|netcat|socat') },
  { why: 'adds or changes user accounts', re: cmd('useradd|adduser|usermod|userdel|groupadd|passwd|chpasswd|visudo') },
  { why: 'changes who can use sudo', re: /\/etc\/sudoers/i },
];

/** Why a command needs approval, or null when it can run straight away. */
export function approvalReason(command: string): string | null {
  const hits = [...new Set(RULES.filter((r) => r.re.test(command)).map((r) => r.why))];
  return hits.length ? hits.join('; ') : null;
}
