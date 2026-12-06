---
name: crewline-setup
description: Guides a person through installing and configuring Crewline, the self-hosted workspace where one person works with a team of AI agents, on their own Linux server with Docker. Use when someone wants to set up, install, deploy, self-host, update, back up, move or troubleshoot Crewline, or asks for help with its .env file, Claude token, GitHub token, HTTPS, Cloudflare Tunnel, Caddy or first sign-in.
---

# Setting up Crewline

You are helping one person get Crewline running on their own server. Crewline is a web app (Node, Postgres, Docker Compose) where the owner works with AI agents that run Claude Code on the owner's Claude subscription. There is exactly one account, the owner's. The README in the repository is the full reference; this guide is how to walk someone through it.

## How to work

- **Go one step at a time.** Say what the step does in a sentence, give the command, and check the result before moving on. Don't paste the whole guide at once.
- **If you can run commands** (Claude Code or another agent with a shell), run the checks yourself and show the person what you found. Ask before anything that changes their system: installing packages, starting or stopping containers, editing `.env`, opening firewall ports.
- **If you can't run commands** (a chat assistant), give one command at a time in a code block and ask the person to paste back the output. Read it carefully before the next step.
- **Find out where you are first.** Are you on the server, or on the person's own computer? Steps 1 to 6 and step 8 of the checklist run on the server. Making the Claude token (step 3) runs on their own computer. If you run on their computer and they have SSH access, you can run server commands as `ssh user@server '<command>'`, but ask first.
- **Use plain words.** Many people setting this up haven't run a server before. Explain terms like "volume", "reverse proxy" or "tunnel" in one short phrase the first time.

## Secrets: the rules

Three values are secret: `POSTGRES_PASSWORD`, `CLAUDE_CODE_OAUTH_TOKEN` and `GITHUB_TOKEN`. Anyone with the Claude token can use the person's Claude subscription; anyone with the GitHub token can write to their repositories.

- **Never ask the person to paste a token or password into the chat.** Tell them to put it into `.env` themselves, with an editor on the server (`nano .env`).
- **Never print `.env`**, and never run `cat .env`, `docker compose config` or `env` where secrets would show. To check what's filled in without showing values, run:

  ```sh
  awk -F= '/^(POSTGRES_PASSWORD|CLAUDE_CODE_OAUTH_TOKEN|GITHUB_TOKEN|TRUST_PROXY|ALLOWED_ORIGINS)=/ { v = substr($0, index($0, "=") + 1); print $1 ": " (v == "" ? "empty" : v == "change-me" ? "still the example value" : "set") }' .env
  ```

- **You may make the database password yourself**, because it's never shown: only before the first start (see step 5).
- If a secret does appear in the conversation anyway, tell the person, and suggest they replace it: `claude setup-token` again for Claude, and revoke and remake the GitHub token.
- Never weaken the defaults to make something work: don't bind the app to `0.0.0.0`, don't open port 3000 in the firewall, and don't turn off the sandbox. Find the real cause.

## The checklist

Work through these in order. Each has a check that tells you it worked.

### 1. The server is ready

They need a Linux server that stays on (2 CPU cores and 4 GB RAM is a comfortable minimum, about 10 GB of free disk), with Docker and the Compose plugin.

```sh
uname -a; nproc; free -h; df -h .
docker --version && docker compose version
```

- If Docker is missing, point them to https://docs.docker.com/engine/install/ for their distribution, and to the "Linux post-installation steps" page if they want to run Docker without `sudo`. Don't pipe install scripts into a shell without showing them what it is and asking.
- If `docker compose` fails but `docker-compose` works, they have the old Compose. Recommend installing the Compose plugin.
- If they get "permission denied" on the Docker socket, they need `sudo` or to be in the `docker` group (then log out and back in).

### 2. Download Crewline

```sh
git clone <repository-url> Crewline
cd Crewline
cp .env.example .env
chmod 600 .env
```

Use the repository address they give you. If `Crewline` already exists, `cd` into it and run `git status` instead of cloning again; if `.env` already exists, don't overwrite it.

**Check:** `ls` shows `docker-compose.yml`, `Dockerfile` and `.env`.

### 3. The Claude token

On **their own computer**, with Claude Code installed (https://docs.claude.com/en/docs/claude-code):

```sh
claude setup-token
```

It signs them in to Claude in the browser and prints a token starting with `sk-ant-oat`. They paste it into `.env` on the server as `CLAUDE_CODE_OAUTH_TOKEN=`. They need a Claude Pro or Max plan for real agents.

If they want to look around first, they can leave it empty: agents are then simulated (they follow a script and change nothing), and they can add the token later.

### 4. The GitHub token

The Crewline server uses it to clone, push the agents' branches and merge. Agents never see it. Walk them through it on github.com:

1. **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.**
2. A name such as "Crewline", and an expiry they're happy to renew.
3. **Repository access: Only select repositories**, and the repositories they'll link to projects.
4. **Repository permissions: Contents → Read and write.** Nothing else is needed.
5. Generate it and put it into `.env` as `GITHUB_TOKEN=` (it starts with `github_pat_`).

They can also skip it and add the token later in the app (Settings, or a project's settings), where it's stored encrypted.

### 5. Fill in `.env`

First check whether Crewline has been started before on this server, because the database password can only be chosen before the first start:

```sh
docker volume ls --format '{{.Name}}' | grep -i pgdata || echo "no database yet"
```

If there's no database yet, offer to set a random database password yourself. This writes it without showing it:

```sh
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" .env
```

If a database already exists, don't change `POSTGRES_PASSWORD`: the database keeps the password it was created with.

Then have them add the two tokens with `nano .env` (save with Ctrl+O, Enter; exit with Ctrl+X), and run the `awk` check from [Secrets: the rules](#secrets-the-rules). You want `POSTGRES_PASSWORD: set`, and the tokens `set` (or `empty` if they chose to skip them). Leave `TRUST_PROXY` and `ALLOWED_ORIGINS` until step 7.

### 6. Start it

```sh
docker compose up -d --build
```

The first build takes several minutes (it installs Node, git, Python, Chromium and Firefox for the agents). Then:

```sh
docker compose ps
curl -s http://127.0.0.1:3000/api/health
```

**Check:** both `app` and `db` are running, `db` is healthy, and the health check answers `{"ok":true}`. The app can take up to a minute after the build to become ready. If not, read `docker compose logs --tail 100 app` and use [Troubleshooting](#troubleshooting).

The app listens only on `127.0.0.1:3000`, the server itself. That's on purpose.

### 7. A way in from the browser

Ask which they prefer, and recommend based on their answer:

| Option | Good for | Needs |
| --- | --- | --- |
| **SSH tunnel** | Just trying it, or only ever using it from one computer | Nothing new. Remote agents can't connect this way. |
| **Cloudflare Tunnel** | Using it from anywhere over HTTPS, without opening ports | A domain on Cloudflare (free plan is fine) |
| **Caddy** | HTTPS on their own domain, on a server with a public IP | Ports 80 and 443 open, DNS pointing at the server |

**SSH tunnel.** On their own computer: `ssh -N -L 3000:127.0.0.1:3000 user@server`, leave it running, and open http://localhost:3000. Nothing to change in `.env`.

**Cloudflare Tunnel.** In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels → Create a tunnel**, run the install command it shows on the server, then add a public hostname (such as `crewline.example.com`) with the service `http://localhost:3000`. Strongly suggest a Cloudflare Access application on that hostname that only lets their own email in. If they'll use remote agents, they also need an Access application for the path `/mcp` with a **Bypass** policy (Crewline protects that path with its own per-agent tokens).

**Caddy.** Install Caddy (https://caddyserver.com/docs/install), then `/etc/caddy/Caddyfile`:

```
crewline.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

and `sudo systemctl reload caddy`. Caddy fetches the certificate on its own once DNS points at the server. With nginx instead, WebSocket upgrades on `/ws` must be passed through.

**After Cloudflare Tunnel or Caddy**, set in `.env` (with their real address, `https://`, no trailing slash):

```sh
TRUST_PROXY=true
ALLOWED_ORIGINS=https://crewline.example.com
```

and apply it with `docker compose up -d` (a plain `restart` doesn't reread `.env`).

**Check:** the address opens Crewline's **Set up Crewline** screen.

### 8. Create the owner account, right away

Tell them to open Crewline and create their account now: name, email, and a password of at least 8 characters. The first account is the owner and the only one; after it exists nobody else can sign up. Doing it straight away means nobody else can get there first.

**Check:** they're signed in and see the sidebar with the starting agents (Project Manager, Atlas, Pixel, Scout, Quill and Dev-Ops).

### 9. First project and repository

1. Create a project with a name and a 2 to 5 letter key (card ids start with it, like `WEB-12`).
2. In the project's settings (the gear next to its name), paste the repository address (`https://github.com/owner/repo`), set **Branch to merge into** (usually `main`), **Save**, then **Test access**.
3. Soon after, the Project Manager proposes named checks (how to run the tests). They approve them in the project settings under **Checks**.

**Check:** **Test access** succeeds. If it fails, see Troubleshooting.

### 10. First task, and settings

Suggest they post a small, concrete request in the project discussion, such as "Add a /health endpoint that returns the app version, with a test", and watch the Project Manager plan it and an agent work on the card.

Then point them at **Settings** in the sidebar: **Agents at once** (how many runs at a time; more uses their Claude limits faster), **Time limit per run**, **Default model**, **Require my approval for every merge**, and **Project Manager check-ins**.

Optional extras, if they ask: Dev-Ops for running commands on their other machines, Skills (like Impeccable for UI design), remote agents, and Verify on staging. The README covers each.

## Troubleshooting

Start with `docker compose ps` and `docker compose logs --tail 200 app`. Then match what you see:

| Symptom | Cause and fix |
| --- | --- |
| `Set POSTGRES_PASSWORD in .env` | `.env` is missing or the value is empty. Back to step 5. |
| `app` keeps restarting, logs mention `password authentication failed` | `POSTGRES_PASSWORD` changed after the database was created. Put the old value back, or change it inside the database: `docker compose exec db psql -U crewline -c "alter user crewline password '...'"` (have them type the new password themselves), update `.env` to match, and `docker compose up -d`. |
| Port already in use | Something else uses port 3000. Set `PORT=3001` (or another) in `.env`, `docker compose up -d`, and use that port in the tunnel or proxy. |
| The page won't open from another computer | Expected: it only listens on the server. Use one of the options in step 7. Don't change `BIND_ADDRESS`. |
| "This request came from another site and was blocked." | Missing `ALLOWED_ORIGINS`, or it doesn't match the address in the browser exactly (`https://`, no trailing slash). Fix and `docker compose up -d`. |
| Signed out right after signing in | Behind HTTPS without `TRUST_PROXY=true`, or `COOKIE_SECURE=true` while opening it over plain HTTP. |
| Nothing updates live | The proxy isn't passing WebSockets through on `/ws`. |
| Agents answer with scripted text and change nothing | Simulated mode: the Claude token is empty or wasn't picked up. Run the `awk` check, then `docker compose up -d`. |
| Agent runs fail with an authentication error | The Claude token was revoked or is wrong. Run `claude setup-token` again and replace it. |
| **Test access** fails | The GitHub token doesn't include that repository, lacks **Contents: Read and write**, or has expired. Or the address is wrong (it must be `https://github.com/owner/repo` or `git@github.com:owner/repo.git`). |
| The build fails while downloading packages | Network or disk space. Check `df -h` and try `docker compose build` again. |
| Forgot the password | `docker compose exec app node server/signin-link.ts` prints a single-use sign-in link (valid 24 hours). They open their Crewline address followed by the part it prints, and set a new password. |

## Later: updating, backups, moving

**Update:**

```sh
cd Crewline && git pull && docker compose up -d --build
```

**Back up** (from the `Crewline` folder). The database, plus the key that encrypts tokens and SSH keys saved in the app:

```sh
docker compose exec -T db pg_dump -U crewline crewline > crewline-$(date +%F).sql
docker compose exec -T app tar czf - -C /data/secrets . > crewline-secrets.tgz
```

Both files, and `.env`, are the whole workspace: tell them to keep the three somewhere safe and private.

**Move to a new server:** steps 1 and 2 there, copy `.env` and both backup files in, then instead of step 6:

```sh
docker compose build
docker compose up -d --wait db
docker compose exec -T db psql -U crewline crewline < crewline-YYYY-MM-DD.sql
docker compose run --rm --no-deps -v "$PWD":/b app tar xzf /b/crewline-secrets.tgz -C /data/secrets
docker compose up -d
```

## When you're done

Sum up for them in a few lines: the address they use, how they reach it, whether agents are real or simulated, which repository is linked, and the two commands to remember (updating, and `server/signin-link.ts` for a forgotten password). Remind them to back up.
