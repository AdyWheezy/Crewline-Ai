# syntax=docker/dockerfile:1
# Crewline in a container. sh deploy.sh builds and starts it for you: see docs/deploy.md.
# Agents run inside it too, so they reach this container and nothing else of your computer.
#
#   docker build -t crewline --build-arg ENGINES="claude codex" .
#   docker run -d --name crewline -p 127.0.0.1:4747:4747 -v crewline:/data crewline
#   docker logs crewline        prints the code that makes you the owner
#
# No agent program is in the image unless you name it in ENGINES: claude, codex, opencode. Each has terms of its own.
# Projects that need more than Node and git, such as Python, get it from an image of yours that starts with FROM crewline.

ARG NODE_IMAGE=node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

# What this makes is the same for every kind of processor, so it runs once, on the one that builds.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
COPY . .
RUN npm ci --no-audit --no-fund
# There is no git history in here, so the build is told which version it is. Crewline uses it to say when there is a newer one.
ARG BUILT_COMMIT=""
ARG BUILT_BRANCH=""
ARG BUILT_FROM=""
RUN npm run build

FROM ${NODE_IMAGE}
# Debian trixie, because its git is new enough: Crewline needs 2.45. tini clears up after programs that agents leave behind.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git ripgrep tini \
  && rm -rf /var/lib/apt/lists/*

ARG ENGINES=""
RUN set -eu; for engine in $ENGINES; do \
    case "$engine" in \
      claude) package=@anthropic-ai/claude-code ;; \
      codex) package=@openai/codex ;; \
      opencode) package=@opencode/cli ;; \
      *) echo "ENGINES knows claude, codex and opencode, not $engine" >&2; exit 1 ;; \
    esac; \
    npm install --global --no-audit --no-fund --allow-scripts="$package" "$package"; \
  done; npm cache clean --force >/dev/null 2>&1

COPY --from=build /src/packages/crewline/package.json /src/packages/crewline/LICENSE /src/packages/crewline/THIRD-PARTY.md /opt/crewline/
COPY --from=build /src/packages/crewline/bin /opt/crewline/bin
COPY --from=build /src/packages/crewline/dist /opt/crewline/dist
RUN chmod 755 /opt/crewline/bin/crewline.cjs \
  && ln -s /opt/crewline/bin/crewline.cjs /usr/local/bin/crewline \
  && install -d -o node -g node -m 700 /data

ENV NODE_ENV=production \
    CREWLINE_DATA_DIR=/data \
    CREWLINE_HOST=0.0.0.0 \
    CREWLINE_PORT=4747 \
    CREWLINE_ISOLATION=container
USER node
WORKDIR /data
VOLUME /data
EXPOSE 4747
# Agents get time to save their work.
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.CREWLINE_PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["tini", "--", "crewline"]
CMD ["start"]
