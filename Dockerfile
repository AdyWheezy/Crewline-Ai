FROM node:26-bookworm-slim

# Tools agents use while they work: git, search, and what common test suites need, plus a
# headless browser (Chromium, with fonts) that agents drive through Playwright MCP, and Firefox and
# pytest for projects' own test suites (named checks; Firefox runs headless).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates ripgrep python3 python3-pytest python3-venv build-essential curl procps \
    chromium firefox-esr fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*

# Each agent runs as its own unprivileged user, created when the agent first runs. Their home
# folders (Claude Code sessions) live under /home/agent/.claude/homes, on a volume.
RUN useradd --create-home --uid 1001 --shell /bin/bash agent \
 && mkdir -p /home/agent/.claude /data/workspaces /data/secrets \
 && chown -R agent:agent /home/agent \
 && chmod 700 /data/secrets

WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY public ./public
COPY docker/claude-agent /usr/local/bin/claude-agent
RUN chmod 755 /usr/local/bin/claude-agent \
 # Agents run as their own users and clone from the server's copy of each repository.
 && git config --system --add safe.directory '*'

ENV PORT=3000 LOG=true \
    WORKSPACE_DIR=/data/workspaces SECRET_KEY_FILE=/data/secrets/secret.key \
    AGENT_USER=agent AGENT_HOME=/home/agent AGENT_LAUNCHER=/usr/local/bin/claude-agent
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# The server stays root inside the container, with most privileges dropped (see docker-compose.yml),
# and starts each agent as that agent's own user.
# Node runs the TypeScript sources directly; there is no build step.
CMD ["node", "server/index.ts"]
