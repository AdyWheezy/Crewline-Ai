#!/bin/sh
# Puts Crewline on a server with Docker, and keeps it up to date. See docs/deploy.md.
#
#   sh deploy.sh                 set it up, or change how it is set up
#   sh deploy.sh update          change to the newest version, and go back if that one doesn't start
#   sh deploy.sh link [email]    a new sign-in link
#   sh deploy.sh backup          copy the data into ./backups
#   sh deploy.sh restore <dir>   put a copy back
#   sh deploy.sh logs | status | stop
#
# Options for setting up, so that nothing is asked:
#   --domain crewline.example.com   the address people open, with https. It has to lead to this server
#   --proxy crewline.example.com    the same, for a server that already has a proxy with https. Lead it to 127.0.0.1:4747
#   --local                         only for this computer, without https
#   --engines "claude codex"        the agent programs to put in: claude, codex, opencode, or none
set -eu

say() { printf '%s\n' "$*"; }
fail() { printf '\n%s\n' "$*" >&2; exit 1; }
dc() { docker compose "$@"; }

need_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker isn't here yet. Install it first: https://docs.docker.com/engine/install/"
  docker compose version >/dev/null 2>&1 || fail "This Docker has no \"docker compose\". Install its compose plugin: https://docs.docker.com/compose/install/"
  docker info >/dev/null 2>&1 || fail "Docker doesn't answer. Is it running, and may this account use it? Try again with sudo."
}

# One setting in .env, which docker compose reads by itself. Everything else in the file stays.
keep() {
  touch .env
  { grep -v "^$1=" .env || true; printf '%s=%s\n' "$1" "$2"; } > .env.new
  mv .env.new .env
}
kept() { [ -f .env ] && sed -n "s/^$1=//p" .env | tail -n 1 || true; }
ask() { printf '%s ' "$1" >&2; IFS= read -r answer || answer=''; printf '%s' "$answer"; }

# The image has no git history, so it is told which version it is. That is how it knows later that there is a newer one.
note_version() {
  BUILT_COMMIT=$(git rev-parse HEAD 2>/dev/null || true)
  BUILT_BRANCH=$(git symbolic-ref --short -q HEAD 2>/dev/null || true)
  BUILT_FROM=$(git remote get-url "$(git config --get "branch.$BUILT_BRANCH.remote" 2>/dev/null || echo origin)" 2>/dev/null | sed -E 's#^(https?://)[^/@]*@#\1#; s#^(ssh://)?git@([^:/]+)[:/]#https://\2/#' || true)
  export BUILT_COMMIT BUILT_BRANCH BUILT_FROM
}

# Waits until Crewline answers.
healthy() {
  tries=0
  while [ "$tries" -lt "${DEPLOY_TRIES:-60}" ]; do
    id=$(dc ps -q crewline 2>/dev/null || true)
    if [ -n "$id" ]; then
      case "$(docker inspect --format '{{.State.Health.Status}} {{.RestartCount}}' "$id" 2>/dev/null || true)" in
        healthy*) return 0 ;;
        *" 3" | *" 4" | *" 5") return 1 ;;
      esac
    fi
    tries=$((tries + 1))
    sleep "${DEPLOY_WAIT:-2}"
  done
  return 1
}

# Runs a line inside, also while Crewline is stopped or broken.
inside() {
  if [ "$1" = stopped ] || [ -z "$(dc ps -q --status running crewline 2>/dev/null || true)" ]; then shift; dc run --rm -T --no-deps --entrypoint sh crewline -c "$1"; else shift; dc exec -T crewline sh -c "$1" </dev/null; fi
}

show_link() {
  say ''
  say "$(dc exec -T crewline crewline link "$@" </dev/null)"
}

setup() {
  domain=$(kept CREWLINE_DOMAIN); own=$(kept CREWLINE_OWN_PROXY); engines=$(kept ENGINES); asked=''; had_engines=''
  [ -f .env ] && grep -q '^ENGINES=' .env && had_engines=yes
  while [ $# -gt 0 ]; do
    case "$1" in
      --domain) [ $# -ge 2 ] || fail 'Say which, for example --domain crewline.example.com'; domain=$2; own=''; asked=yes; shift 2 ;;
      --proxy) [ $# -ge 2 ] || fail 'Say which address leads to your proxy, for example --proxy crewline.example.com'; domain=$2; own=yes; asked=yes; shift 2 ;;
      --local) domain=''; own=''; asked=yes; shift ;;
      --engines) [ $# -ge 2 ] || fail 'Say which, for example --engines "claude codex", or --engines none'; engines=$2; had_engines=yes; shift 2 ;;
      *) fail "deploy.sh doesn't know $1. Read the first lines of the file." ;;
    esac
  done
  need_docker
  if [ -t 0 ]; then
    if [ -z "$asked" ]; then
      say 'Which address will people open? It has to lead to this server already, and ports 80 and 443 have to be open.'
      answer=$(ask "For example crewline.example.com. Leave it empty to use it only from this computer.${domain:+ It is $domain now, and - removes it.}")
      case "$answer" in -) domain=''; own='' ;; ?*) domain=$answer ;; esac
    fi
    if [ -z "$had_engines" ]; then engines=$(ask 'Which agent programs should be in it? claude, codex, opencode, with a space between. Empty for none:'); fi
  elif [ -z "$asked" ] && [ ! -f .env ]; then fail 'Nobody is here to answer, so say --domain <address> or --local.'; fi
  [ "$engines" = none ] && engines=''
  domain=$(printf '%s' "$domain" | sed -E 's#^https?://##; s#/+$##' | tr '[:upper:]' '[:lower:]')
  if [ -n "$domain" ]; then printf '%s' "$domain" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' || fail "$domain isn't a name that can get a certificate. Give a domain such as crewline.example.com, without a port."; fi
  for engine in $engines; do case "$engine" in claude | codex | opencode) ;; *) fail "It knows claude, codex and opencode, not $engine." ;; esac; done

  umask 077
  keep ENGINES "$engines"
  keep CREWLINE_DOMAIN "$domain"
  if [ -n "$domain" ]; then
    keep CREWLINE_ORIGINS "https://$domain"; keep CREWLINE_EDITION team; keep CREWLINE_TRUST_PROXY true
  else keep CREWLINE_ORIGINS ''; keep CREWLINE_EDITION solo; keep CREWLINE_TRUST_PROXY false; fi
  keep CREWLINE_OWN_PROXY "$own"
  if [ -n "$domain" ] && [ -z "$own" ]; then keep COMPOSE_PROFILES https
  else
    keep COMPOSE_PROFILES ''
    [ -z "$(dc --profile https ps -q https 2>/dev/null || true)" ] || dc --profile https rm --stop --force https
  fi

  note_version
  say ''; say 'Building. The first time takes a few minutes.'
  dc up -d --build
  healthy || { dc logs --tail 40 crewline; fail 'Crewline did not start. What it said is above.'; }
  say ''
  if [ -n "$own" ]; then say "Crewline runs. Lead your proxy for https://$domain to 127.0.0.1:$(p=$(kept CREWLINE_PORT); printf '%s' "${p:-4747}"). Examples are in docs/team.md."
  elif [ -n "$domain" ]; then say "Crewline runs at https://$domain. The certificate can take a minute the first time."
  else
    say 'Crewline runs, for this computer only. From your own computer, this opens a way in for as long as it runs:'
    say "  ssh -N -L 4747:127.0.0.1:$(p=$(kept CREWLINE_PORT); printf '%s' "${p:-4747}") you@this-server"
    say 'Then open the link below in your own browser.'
  fi
  say ''; say 'What Crewline says about signing in. Whoever opens a setup link first is the owner:'
  dc logs --no-log-prefix --tail 30 crewline | grep -E 'http|setup code' || true
  say ''; say 'Later: sh deploy.sh update, backup, link, logs or stop.'
}

update() {
  need_docker
  git rev-parse --git-dir >/dev/null 2>&1 || fail 'This folder was not made with git clone, so it has nothing to update from.'
  [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "Files here were changed by hand. See which with \"git status\", and put them back first. Settings belong in .env, which isn't touched."
  up=$(git rev-parse --abbrev-ref '@{upstream}' 2>/dev/null) || fail 'This folder follows no branch on GitHub.'
  say "Looking at $up"
  git fetch --quiet --no-tags "${up%%/*}" || fail 'GitHub could not be reached. Nothing was changed.'
  before=$(git rev-parse HEAD); after=$(git rev-parse '@{upstream}'); short=$(git rev-parse --short "$after")
  if [ "$before" = "$after" ]; then say 'This is the newest version.'; return 0; fi
  git merge-base --is-ancestor "$before" "$after" || fail 'This folder has commits of its own, so update it with git yourself.'
  git log --max-count=20 --format='  %h  %s' "$before..$after"

  umask 077
  copy="/data/backups/$(date -u +%Y-%m-%dT%H-%M-%S)-before-$short.db"
  say ''; say 'Saving the data'
  inside running "if [ -f /data/crewline.db ]; then mkdir -p /data/backups && crewline backup $copy >/dev/null && ls -1 /data/backups/*-before-*.db | sort -r | tail -n +6 | xargs -r rm -f; fi" || fail 'The data could not be saved, so nothing was changed.'
  docker tag crewline crewline:before 2>/dev/null || true

  git merge --quiet --ff-only "$after" || fail 'Git could not bring this folder up to date. Crewline still runs as before.'
  note_version
  say 'Building. Crewline goes on working meanwhile.'
  if ! dc build; then git reset --quiet --keep "$before"; fail 'The new version could not be built. Crewline still runs as before.'; fi
  say 'Changing over'
  if dc up -d && healthy; then
    docker rmi crewline:before >/dev/null 2>&1 || true
    say ''; say "Done. This is $short now. The data from before is in $copy, inside the container."
    return 0
  fi

  dc logs --tail 40 crewline || true
  say ''; say 'The new version did not start. Going back.'
  dc stop crewline || true
  docker tag crewline:before crewline
  git reset --quiet --keep "$before"
  # Nobody worked with the new version yet, so the copy from a moment ago is complete.
  inside stopped "if [ -f $copy ]; then cd /data && rm -f crewline.db-wal crewline.db-shm crewline.db.not-used && mv crewline.db crewline.db.not-used && cp $copy crewline.db; fi"
  dc up -d --no-build
  healthy || fail "The version from before doesn't start either. Look at: sh deploy.sh logs"
  fail 'Crewline runs as before the update, with the same data. What the new version said is above.'
}

backup() {
  need_docker
  umask 077
  stamp=$(date -u +%Y-%m-%dT%H-%M-%S); to="backups/$stamp"
  mkdir -p "$to"
  inside running "rm -rf /tmp/copy && mkdir /tmp/copy && crewline backup /tmp/copy/crewline.db >&2 && cd /data && { [ ! -f secret.key ] || cp secret.key /tmp/copy/; } && { [ ! -d files ] || cp -r files /tmp/copy/; } && tar -C /tmp/copy -cf - . && rm -rf /tmp/copy" > "$to.tar" || { rm -f "$to.tar"; rmdir "$to"; fail 'The data could not be copied.'; }
  tar -C "$to" -xf "$to.tar"
  rm -f "$to.tar"
  say "Saved in $to. Copy it to another computer. With secret.key in it, whoever has it can read the keys you saved."
}

restore() {
  [ -n "${1:-}" ] && [ -f "$1/crewline.db" ] || fail 'Say which copy, for example: sh deploy.sh restore backups/2027-01-31T09-00-00'
  need_docker
  if [ -t 0 ]; then
    answer=$(ask "This replaces what Crewline has now with $1. What it has now is kept beside it. Write yes to go on:")
    [ "$answer" = yes ] || fail 'Nothing was changed.'
  fi
  dc stop crewline
  tar -C "$1" -cf - . | inside stopped "set -e; cd /data; old=before-restore-\$(date -u +%Y-%m-%dT%H-%M-%S); mkdir \$old; for f in crewline.db crewline.db-wal crewline.db-shm secret.key files; do [ ! -e \$f ] || mv \$f \$old/; done; tar --no-same-owner -xf -; echo \"What was there before is in /data/\$old\""
  dc up -d --no-build
  healthy || fail 'Crewline did not start with it. Look at: sh deploy.sh logs'
  say 'Crewline runs with the restored data.'
}

main() {
  cd "$(dirname "$0")"
  what=${1:-setup}
  case "$what" in
    update) update ;;
    link) shift; need_docker; show_link "$@" ;;
    backup) backup ;;
    restore) shift; restore "$@" ;;
    logs) need_docker; dc logs --tail 200 --follow crewline ;;
    status) need_docker; dc ps ;;
    stop) need_docker; dc stop ;;
    help | -h | --help) sed -n '2,/^set -eu/p' "$0" | sed '$d; s/^# \{0,1\}//' ;;
    setup) [ $# -eq 0 ] || shift; setup "$@" ;;
    *) setup "$@" ;;
  esac
}
# In one piece, because an update replaces this very file while it runs.
main "$@"; exit
