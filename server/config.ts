export type Config = {
  port: number;
  host: string;
  /** Postgres connection string. Empty means: use PG* env vars if PGHOST is set, else the embedded database. */
  databaseUrl: string;
  /** Folder for the embedded database. ":memory:" keeps it in memory (tests). */
  dataDir: string;
  /** Send the session cookie only over HTTPS. Turn on in production behind TLS. */
  cookieSecure: boolean;
  /** Trust X-Forwarded-* headers from a reverse proxy. */
  trustProxy: boolean;
  /** Extra origins allowed to call the API, comma-separated in ALLOWED_ORIGINS. */
  allowedOrigins: string[];
  /** Multiplier for simulated agent delays. 1 is normal; tests use a tiny value. */
  agentSpeed: number;
  sessionDays: number;
  log: boolean;

  /** "claude" runs agents through Claude Code; "simulated" runs a scripted stand-in. */
  agentMode: 'claude' | 'simulated';
  /** Long-lived Claude Code token from `claude setup-token`: agents run on that subscription. */
  claudeToken: string;
  /** GitHub token the server uses to clone, push and merge. Agents never see it. */
  githubToken: string;
  /** Where repositories and agent workspaces live. */
  workspaceDir: string;
  /** Unprivileged OS user agents run as (only used when the server runs as root, as in Docker). */
  agentUser: string;
  /** Home folder for that user: Claude Code keeps its sessions here. */
  agentHome: string;
  /** Wrapper that starts Claude Code as the agent user. */
  agentLauncher: string;
  gitName: string;
  gitEmail: string;
  /** Allow local folder paths as project repositories (tests and local experiments only). */
  allowLocalRepos: boolean;
  /** Key file for encrypting tokens saved in the app. Created on first start. */
  secretKeyFile: string;
  /** Check tokens with GitHub when they are saved. */
  verifyGithubTokens: boolean;
};

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const env = process.env;
  const claudeToken = env.CLAUDE_CODE_OAUTH_TOKEN ?? '';
  const mode = env.AGENT_MODE === 'claude' || env.AGENT_MODE === 'simulated' ? env.AGENT_MODE : claudeToken ? 'claude' : 'simulated';
  return {
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl: env.DATABASE_URL ?? '',
    dataDir: env.DATA_DIR ?? './data',
    cookieSecure: env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === 'true',
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    agentSpeed: Number(env.AGENT_SPEED ?? 1),
    sessionDays: 30,
    log: env.LOG !== 'false',
    agentMode: mode,
    claudeToken,
    githubToken: env.GITHUB_TOKEN ?? '',
    workspaceDir: env.WORKSPACE_DIR ?? './data/workspaces',
    agentUser: env.AGENT_USER ?? '',
    agentHome: env.AGENT_HOME ?? '',
    agentLauncher: env.AGENT_LAUNCHER ?? '',
    gitName: env.GIT_AUTHOR_NAME ?? 'Crewline',
    gitEmail: env.GIT_AUTHOR_EMAIL ?? 'crewline@localhost',
    allowLocalRepos: env.ALLOW_LOCAL_REPOS === 'true',
    secretKeyFile: env.SECRET_KEY_FILE ?? './data/secret.key',
    verifyGithubTokens: env.VERIFY_GITHUB_TOKENS !== 'false',
    ...overrides,
  };
}
