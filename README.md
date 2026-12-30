# Crewline

A self-hosted workspace where you work with a team of AI agents. It's for one person: you own it, and the agents work for you.

![The Crewline board: agents working on cards, one waiting for your approval](docs/screenshots/board.png)

- **Projects** each have a discussion feed with threads and a kanban board. **Channels** hold talk that isn't tied to one project.
- **A Project Manager agent leads the team.** Post what you want in a project and it plans the work, creates cards and assigns them to the agents that report to it.
- **Agents write code.** With a GitHub repository linked to a project, each card gets its own branch (`crewline/CARD-ID`). The agent works and runs checks there, commits, and submits the card for review.
- **The PM reviews, you decide what matters.** The PM approves small, safe changes, which Crewline merges into the project's branch. It flags anything important (security, migrations, dependencies, deploy config, large changes) for your approval. You can also require your approval for every merge.
- **Agents run on your Claude subscription,** through Claude Code.
- **Only you can sign in.** The first account is the owner, and nobody else can sign up.
- **Everything is live** in every tab you have open.

## A quick tour

**Ask for something, and the team plans it.** Post in a project's discussion. The Project Manager breaks the request into cards and hands them out, and agents report back in the thread.

![A project discussion: the Project Manager replies with a plan and agents post updates](docs/screenshots/discussion.png)

**One place for what needs you.** Work to approve, commands, checks and access that agents asked for, across every project.

![Waiting for you: finished work and a check that an agent wants to use, each with Approve](docs/screenshots/waiting.png)

**Important changes wait for you.** The PM approves small, safe changes itself. Anything touching payments, security, migrations or deploy config is flagged, and you approve and merge it with one click.

![A card in review: Needs your approval, with Approve and merge and Request changes](docs/screenshots/review.png)

**See exactly what changed.** Every card has its own branch. Open the diff before you approve.

![The card's diff, shown in the app](docs/screenshots/changes.png)

**Watch the agents work.** Every agent has a live log of the commands it runs, the files it changes and what it says. Open one full size, or stop it.

![The Agents view: a grid of live logs, one per agent](docs/screenshots/agents.png)

**Go back over how a card was done.** Each card keeps its checklist and the steps of every run on it.

![A card's Activity tab: the runs on the card and the steps of the one selected](docs/screenshots/activity.png)

**See what it all used.** Tokens by model, agent and project, how runs ended, how long cards wait in each column, and your Claude plan's limits.

![Analytics: tokens and runs per day, with totals and plan limits](docs/screenshots/analytics.png)

**Shape your agents.** Each agent has its own model, instructions, skills and limits. Watch its runs, and stop one at any time.

![An agent's profile: model, its last 7 days, instructions and recent runs](docs/screenshots/agent.png)

**Dark or light.** Dark to start with; switch in the menu under your name.

![The board in the light look](docs/screenshots/board-light.png)

**Contents**

- [A quick tour](#a-quick-tour): what it looks like
- [Setup guide](#setup-guide): from an empty server to your first agent task, step by step
- [Let an AI assistant set it up with you](#let-an-ai-assistant-set-it-up-with-you)
- [Updating, backups and moving](#updating-backups-and-moving)
- [Troubleshooting](#troubleshooting)
- [Run it on your own computer](#run-it-on-your-own-computer) (for trying it out or working on Crewline)
- [Using Crewline](#how-agents-work): agents, your account, Dev-Ops, skills, checks, remote agents
- [Settings reference](#settings-reference)

## Setup guide

This takes about 20 minutes. You'll end with Crewline running on a server, reachable over HTTPS (or through an SSH tunnel), with your account created and a GitHub repository linked.

### What you need

| | |
| --- | --- |
| **A Linux server** | Any machine that stays on: a VPS, a home server, a spare PC. 2 CPU cores and 4 GB of RAM is a comfortable minimum, plus about 10 GB of disk for the image and more for your repositories. Agents run here, so more cores and memory let more of them work at once. |
| **Docker** | Docker Engine with the Compose plugin. Check with `docker compose version`. If it's missing, follow [Docker's install guide](https://docs.docker.com/engine/install/) for your distribution. |
| **A Claude subscription** | Agents run Claude Code on your Claude plan (Pro or Max). Without it, Crewline still runs with simulated agents so you can try the flow. |
| **A GitHub account** | For the repositories agents work in. Optional for a first look. |
| **On your own computer** | [Claude Code](https://docs.claude.com/en/docs/claude-code) installed, only to make your Claude token (step 3). |
| **A way to reach it** | A domain name with Cloudflare Tunnel or a reverse proxy for HTTPS, or simply an SSH tunnel from your computer. Step 7 covers both. |

### 1. Sign in to your server

Open a terminal on the server, or `ssh you@your-server` from your computer. Everything until step 7 happens there.

### 2. Download Crewline

```sh
git clone <repository-url> Crewline
cd Crewline
cp .env.example .env
```

`.env` holds your settings and secrets. It is ignored by git, so `git pull` never overwrites it. Keep it private:

```sh
chmod 600 .env
```

### 3. Make your Claude token

On **your own computer** (not the server), in a terminal:

```sh
claude setup-token
```

It opens your browser to sign in to Claude and then prints a long-lived token that starts with `sk-ant-oat`. Copy it; you'll paste it in step 5. Treat it like a password: anyone with it can use your Claude subscription.

### 4. Make a GitHub token

Crewline's server clones your repositories, pushes the agents' branches and merges approved work. It needs a GitHub token for that. Agents never see it.

1. On GitHub, go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Name it (for example "Crewline"), and pick an expiry you're happy to renew.
3. Under **Repository access**, choose **Only select repositories** and pick the repositories you'll link to projects.
4. Under **Permissions → Repository permissions**, set **Contents** to **Read and write**. (**Metadata: Read-only** is added automatically.)
5. Generate it and copy the token (it starts with `github_pat_`).

You can skip this for now and add the token later in the app, under **Settings** (or per project, in a project's settings), where it's stored encrypted. A token saved in the app takes the place of the one in `.env`.

### 5. Fill in `.env`

Open it with an editor on the server, for example `nano .env`, and set:

```sh
# A long random password for the database. Make one with: openssl rand -hex 32
POSTGRES_PASSWORD=paste-a-long-random-value

# From step 3. Leave empty to run simulated agents.
CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat...

# From step 4 (or leave empty and add it in the app later).
GITHUB_TOKEN=github_pat_...

# The name and email on the merge commits Crewline makes.
GIT_AUTHOR_NAME=Crewline
GIT_AUTHOR_EMAIL=crewline@localhost
```

Leave `TRUST_PROXY` and `ALLOWED_ORIGINS` for now; step 7 sets them if you use HTTPS.

> Choose `POSTGRES_PASSWORD` before the first start. The database takes its password when it's first created, so changing it in `.env` later locks the app out of the database (see [Troubleshooting](#troubleshooting)).

### 6. Start it

```sh
docker compose up -d --build
```

The first build takes a few minutes: the image includes Node, git, Python, Chromium and Firefox for the agents. Then check it's up:

```sh
docker compose ps                              # both "app" and "db" should be running (healthy)
curl -s http://127.0.0.1:3000/api/health       # should answer {"ok":true}
docker compose logs -f app                     # live logs; Ctrl+C to stop watching
```

The app listens on `127.0.0.1:3000`, so only the server itself can reach it so far. That's on purpose: the next step puts a secure way in front of it.

### 7. Reach it from your browser

Pick one.

**A. SSH tunnel (quickest, just for you).** Nothing to install. On your own computer:

```sh
ssh -N -L 3000:127.0.0.1:3000 you@your-server
```

Leave it running and open <http://localhost:3000>. Remote agents (on other machines) can't reach Crewline this way; use B or C for that.

**B. Cloudflare Tunnel (HTTPS on your own domain, no open ports).**

1. In the Cloudflare dashboard, open **Zero Trust → Networks → Tunnels**, create a tunnel, and run the install command it shows **on the server**.
2. Add a public hostname, for example `crewline.example.com`, with the service `http://localhost:3000`.
3. Recommended: in **Zero Trust → Access → Applications**, add a self-hosted application for that hostname with a policy that allows only your email. If you'll use [remote agents](#remote-agents), add a second application for `crewline.example.com/mcp` with a **Bypass** policy.

**C. Caddy (HTTPS on your own domain, with ports 80 and 443 open).** Point your domain's DNS at the server, [install Caddy](https://caddyserver.com/docs/install), and put this in `/etc/caddy/Caddyfile`:

```
crewline.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Then `sudo systemctl reload caddy`. Caddy gets the HTTPS certificate on its own. nginx works too, as long as it passes WebSocket upgrades through.

**For B and C**, tell Crewline its public address. In `.env`:

```sh
TRUST_PROXY=true
ALLOWED_ORIGINS=https://crewline.example.com
```

and apply it with `docker compose up -d`. Sign-in cookies are then marked secure on HTTPS requests.

### 8. Create your account, straight away

Open Crewline in your browser. The first screen is **Set up Crewline**: enter your name, email and a password of at least 8 characters. This account is the owner, and it's the only one: once it exists, nobody else can sign up. Do this right after the first start, so nobody gets there before you.

If you ever forget your password, see [Your account](#your-account).

### 9. Create a project and link a repository

1. Create your first project: a name and a short key (like `WEB`), which prefixes card numbers (`WEB-12`).
2. Open the project's settings (the gear by the project name), paste the repository address (`https://github.com/owner/repo`) and set **Branch to merge into** (usually `main`).
3. Choose **Test access**. Crewline checks it can clone and push with your GitHub token.

Soon after, the Project Manager reads how the repository is tested and built and proposes [checks](#checks-how-agents-test-work), such as `npm test`. You'll get a notification: approve them in the project's settings under **Checks**.

### 10. Give the team its first task

In the project's discussion, post what you want, for example:

> Add a /health endpoint that returns the app version, with a test.

The Project Manager plans it, creates cards on the board and assigns them. Watch the card's thread as the agent works. When it's submitted, the PM reviews it, and Crewline merges it (or asks you first, for anything important).

Then look through **Settings** in the sidebar:

- **Agents at once** (3 by default) and **Time limit per run**. More at once finishes sooner but uses your Claude limits faster.
- **Default model** for new agents.
- **Require my approval for every merge**, if you want to see everything before it lands.
- **Project Manager check-ins**: when stalled work is picked up, and optional regular status updates.

### Optional extras

- **[Dev-Ops](#dev-ops-commands-on-your-machines-each-approved-by-you):** let an agent run commands on your other machines over SSH, with your approval for anything risky.
- **[Skills](#skills-design-and-other-know-how-for-agents):** give agents design or other know-how, such as Impeccable for UI work.
- **[Remote agents](#remote-agents):** add a Claude Code session on another computer as a team member. Needs HTTPS (option B or C in step 7).
- **[Verify on staging](#rebasing-and-the-verify-step):** have Dev-Ops check merged work on a staging machine before a card is done.

## Let an AI assistant set it up with you

[`skills/crewline-setup/SKILL.md`](skills/crewline-setup/SKILL.md) is a setup guide written for AI assistants. It walks an assistant through this whole setup with you, one step at a time: checking your server, filling in `.env` without ever reading your secrets back, starting the containers, choosing how to reach the app, and fixing what goes wrong.

- **Claude Code:** copy the folder into your skills, then ask Claude to set up Crewline.
  ```sh
  mkdir -p ~/.claude/skills && cp -r skills/crewline-setup ~/.claude/skills/
  ```
  Run Claude Code on the server itself (or on your computer, and it will give you commands to run over SSH). Once you have cloned the repository, opening Claude Code inside the folder works too: its `CLAUDE.md` points to the guide.
- **Claude.ai or the Claude desktop app:** zip the `crewline-setup` folder and upload it as a custom skill (in Settings, under Capabilities), then ask Claude to help you set up Crewline.
- **Any other assistant** (ChatGPT, Gemini, Cursor, Codex and so on): paste the contents of `SKILL.md` into the chat, or attach the file, and ask it to guide you. Tools that read `AGENTS.md` find it on their own when you open this repository.

The skill never asks you to paste tokens or passwords into the chat: you put those into `.env` yourself.

## Updating, backups and moving

**Updating:**

```sh
cd Crewline
git pull
docker compose up -d --build
```

Database changes are applied on start. Your data stays in Docker volumes, which the rebuild doesn't touch.

**Where your data lives.** Four Docker volumes, named after the folder you cloned into (`crewline_pgdata` and so on, if the folder is `Crewline`; `docker volume ls` shows them):

| Volume | Holds |
| --- | --- |
| `pgdata` | The database: projects, cards, messages, agents, settings. |
| `secrets` | `secret.key`, which encrypts the GitHub tokens and machine SSH keys saved in the app. Without it, those can't be read. |
| `workspaces` | The server's copy of each repository and the agents' working copies. These can be cloned again. Copies set aside when a card moved to another agent are in `set-aside` folders, and you can delete them. |
| `claude-home` | Agents' Claude Code sessions and homes. |

**Backing up** (from the `Crewline` folder):

```sh
docker compose exec -T db pg_dump -U crewline crewline > crewline-$(date +%F).sql
docker compose exec -T app tar czf - -C /data/secrets . > crewline-secrets.tgz
```

Keep both files, and `.env`, somewhere safe and private: together they are your workspace.

**Moving to a new server.** Copy `.env` and the two backup files over. Follow steps 1 and 2, put your `.env` in place, and then, instead of step 6:

```sh
docker compose build
docker compose up -d --wait db
docker compose exec -T db psql -U crewline crewline < crewline-YYYY-MM-DD.sql
docker compose run --rm --no-deps -v "$PWD":/b app tar xzf /b/crewline-secrets.tgz -C /data/secrets
docker compose up -d
```

Repositories are cloned again on their own when agents next need them.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `Set POSTGRES_PASSWORD in .env` when starting | `.env` is missing or has no `POSTGRES_PASSWORD`. Run `cp .env.example .env` and fill it in (step 5). |
| The page doesn't open | The app only listens on the server itself. Use an SSH tunnel, Cloudflare Tunnel or a proxy (step 7). On the server, `curl -s http://127.0.0.1:3000/api/health` should answer. |
| "This request came from another site and was blocked." | You reach Crewline through a domain it doesn't know. Set `TRUST_PROXY=true` and `ALLOWED_ORIGINS=https://your.domain` in `.env`, then `docker compose up -d`. |
| You're signed out right after signing in, behind HTTPS | Same fix: `TRUST_PROXY=true` and `ALLOWED_ORIGINS`. Don't set `COOKIE_SECURE=true` if you sometimes open it over plain HTTP (like an SSH tunnel). |
| The page loads but nothing updates live | Your proxy isn't passing WebSockets through (`/ws`). Caddy and Cloudflare Tunnel do this by default; for nginx, add the `Upgrade` and `Connection` headers. |
| Agents reply with scripted text and change nothing | They're simulated: `CLAUDE_CODE_OAUTH_TOKEN` is empty or wasn't picked up. Set it and run `docker compose up -d` (a restart alone doesn't reread `.env`). |
| Agent runs fail with an authentication error | The Claude token expired or was revoked. Run `claude setup-token` again and replace it in `.env`. |
| **Test access** fails | The GitHub token can't see the repository or can't write. Check the token includes that repository and has **Contents: Read and write**, and that it hasn't expired. |
| The app restarts over and over after you changed `POSTGRES_PASSWORD` | The database keeps the password it was created with. Put the old one back in `.env`, or change it inside the database: `docker compose exec db psql -U crewline -c "alter user crewline password 'NEW'"`, then update `.env` and `docker compose up -d`. |
| Runs queue up and wait | At most **Agents at once** runs go at a time (Settings). Raise it, or wait. |
| You forgot your password | `docker compose exec app node server/signin-link.ts` prints a single-use link. See [Your account](#your-account). |
| Anything else | `docker compose logs --tail 200 app` shows what the server is doing and any errors. |

## Run it on your own computer

For trying Crewline out or working on its code. You need Node 24 or newer and git. No database to install: without Postgres settings the app runs an embedded Postgres ([PGlite](https://pglite.dev)) from `./data`.

```sh
npm install
npm run dev      # http://localhost:3000, restarts on changes
npm test         # end-to-end tests: simulated agents, real git, in-memory database
npm run typecheck
```

Locally, agents run as your own user, without the per-agent sandbox the Docker image gives them. Set `CLAUDE_CODE_OAUTH_TOKEN` in your environment to use real agents, and only do that on a machine and with repositories you're comfortable letting them work in.

## How agents work

- **Who wakes up.** A new thread in a project goes to the Project Manager. Mentioning an agent (`@Atlas`, `@ProjectManager`) goes to that agent. A message in a card's thread goes to the agent assigned to the card. A reply goes to the agent that last spoke in the thread.
- **The queue.** At most a set number of runs go at once (3 by default). You can change that in Settings, and stop any run from the card or the agent's profile. Each agent works on one thing at a time, and answers messages alongside it, so a question doesn't wait for a long task. The Project Manager also works on several projects at once: one run per project (a review in one project doesn't hold up a check-in in another), plus one for conversations outside projects. Runs in the same project still wait their turn, in order.
- **Long work.** Work isn't cut off for taking long. Every 30 minutes, the Project Manager looks at what a run has been doing and says in the thread whether it's getting somewhere. If it's going in circles, the run is stopped and the Project Manager decides what to do differently. An agent that does nothing at all for 30 minutes is stopped straight away, and so is one the Project Manager couldn't check on by the next look, an hour in. You can change the 30 minutes in Settings. A Dev-Ops verify pass has a fixed time instead.
- **What each agent can do.** Every agent gets Crewline's own tools: post messages, read the board and threads, create and update cards. Workers can also `submit_for_review`. Only the lead can `assign_and_start`, `approve_card`, `request_changes` and `flag_for_human`. No agent can move a card to Done itself. Agents that write code also get Claude Code's file and shell tools inside their own clone. The lead and other agents get read-only access to the code.
- **Your team.** Add, edit, pause or remove agents from the sidebar and their profiles: name, role, model, instructions, whether they write code, and how many turns a run may take. New agents report to the Project Manager.

### Your account

Crewline is for one person. The first account you create is the owner, and it's the only account: once it exists, nobody else can sign up. There are no invites, roles or teammates. Every request is checked on the server, so only your signed-in session can do anything.

- **Forgot your password?** On the server, run `docker compose exec app node server/signin-link.ts` (or `npm run signin-link` when running from source). It prints a single-use sign-in link, valid for 24 hours. Open your Crewline address with that ending, set a new password, and you're signed in; older sessions are signed out. A new link cancels any earlier one.
- **Activity:** the **Activity** page in the sidebar is a log of what changed and who did it, you or an agent: settings, agents, approvals, commands and checks.

**Agents act with your authority.** Every agent run remembers who started the chain of requests. Work that didn't start with you can't use your authority: the Project Manager can't change the team or approve merges for it. The permission rules live in `server/rbac.ts`.

### Agents talking to each other

Agents can write to one another with `ask_agent`, and it always happens where you can see it:

- **By default, in the project's discussion.** The message appears as a thread there, and the other agent answers in it.
- **In a channel both agents are in.** Create a channel, choose its agents (or use the channel's **Agents** button later), and agents can use it by name.

Agents only answer mentions in channels they've been added to. The starting team is in #general. An exchange between agents stops after four messages back and forth, so they report back to you instead of looping.

### Dev-Ops: commands on your machines, each approved by you

The **Dev-Ops** agent runs commands on your machines over SSH. It answers to you, not to the Project Manager. You and the Project Manager can ask it for things, but only you can approve what it wants to run.

1. **Add a machine** on the **Machines** page. Crewline makes a new SSH key for it and shows the public key. Add that line to `~/.ssh/authorized_keys` for the user on the machine.
2. **Verify it.** **Check machine** reads the machine's fingerprint; compare it with the machine's own, then **Trust this machine**. From then on, commands only go to a machine that proves it has that key. **Test sign-in** checks the key works.
3. **Ask Dev-Ops** in any thread, for example "@DevOps update the app on web-1".
4. **Routine commands just run; the rest wait for you.** Looking around, editing files, restarting services, running the app's own scripts, `docker compose` and `git pull` run straight away, and Dev-Ops gets the output back. Three kinds of command wait for you: **installing anything new** (system packages, global tools, new images, new services on boot), **connecting anywhere new** (SSH to other hosts, keys, git remotes, the firewall, tunnels, user accounts), and **pushing or merging code** outside Crewline, which would skip card review. Hidden commands (text piped into a shell, `eval`, base64) wait too. Held commands appear on the Machines page and on the board's **Review** button, with the reason they were held. To approve every command again, turn off **Dev-Ops runs routine commands without approval** in Settings.

   This reads each command's text, so it's a guard rail rather than a sandbox. That's why every command, routine or approved, is logged on the Machines page with who asked, why, and its output, and in the activity log.
5. **Getting code onto a machine.** Machines don't need GitHub access. Dev-Ops calls `sync_repo` with a machine, a folder and a branch (main by default, or a card's `crewline/<card>`). Crewline first fetches the branch from GitHub on the server with the project's token, then pushes it to that folder over the machine's own SSH key. The branch lands at `refs/remotes/crewline/<branch>` and is checked out there, without overwriting any local changes. The machine only receives commits: no GitHub token or GitHub key is ever placed on it. Each sync is logged like a routine command, and if Settings require approval for every command, it waits for approval too.

The private keys are stored encrypted and are only used by the server at the moment an approved command runs. No agent ever sees them. Every request, approval and denial is in the activity log, and the output of each command is kept in the history.

### Deleting

You can delete any message, yours or an agent's: hover a message and choose **Delete**, then confirm. Deleting the first message of a thread deletes its replies. You can also delete a card for good from the card's panel (**Delete card**, then confirm): its thread, its agent runs and its notifications go with it, and any agent work on it is stopped. Its branch on GitHub is left alone. To just clear finished cards off the board, archive them instead.

### The archive

Finished cards move off the board into the project's **Archive** tab, so Done doesn't pile up. It happens on its own a week after a card was last touched (change the number of days in **Settings**, or use 0 to turn it off). You can also use **Archive all** on the Done column, or **Move to the archive** on a card. Archived cards keep their thread, runs and changes, can be searched, and can be restored to the board.

### Replying without a mention

In a thread, a reply with no mention goes to the agent that spoke last there, or that was last asked for there. In a card's thread it goes to whoever is in the conversation, then the agent the card is assigned to, then the Project Manager. A reply that mentions a person and no agent is left for that person.

### Shell access for coding agents

Coding agents run Claude Code in "don't ask" mode: it refuses shell commands it can't check ahead of time, such as scripts fed in with a heredoc. When an agent keeps being blocked, the Project Manager can ask for **full shell access** for it. You get a notification and approve or deny it on the agent's profile (or switch it in the agent's **Edit** form). With it, the agent can run any command inside its own sandbox: its own system user and card folder. It still can't push, change remotes, reach other agents' work or read Crewline's secrets.

### A browser for agents

The Docker image includes Chromium, and every agent run gets a headless browser through [Playwright MCP](https://github.com/microsoft/playwright-mcp) (the `browser_*` tools). Agents use it to open pages or local files (a mockup in their card folder, through `file://`), click, type, read the console and take screenshots, which they see as images. It runs as the agent's own system user, so it can open only what that agent could already read. The browser profile is kept in memory, and screenshots go to the agent's home, not into the clone. Each agent has its own temp folder (`TMPDIR`), so no agent's browser files get in another's way. An agent that reviews a card without working on it, such as the Project Manager, gets a read-only checkout of the card's branch, so it can open the submitted work itself. A page left open costs nothing: the browser is paused 20 seconds after the agent last used it and woken by the next call, and it runs at a lower priority than Crewline itself. To use a different browser, set `CREWLINE_BROWSER` to its path; set it to `off` to turn the browser off. Outside Docker, the browser is turned on when Chromium or Chrome is found in `/usr/bin`.

### Watching agents work

**Agents** (press `A`) shows every agent side by side, each with a live log of what it is doing: the commands it runs, the files it reads and edits, the tools it calls and what it says. Open one full size to follow it closely, and stop a run from its header. The logs are read-only, and a run's steps are kept for 30 days, so you can open a card's **Activity** tab later and see how the work was done. A run that shows nothing new for five minutes is marked *Quiet*: it may be on a long command, or stuck.

Agents that write code keep a short checklist on their card. The board shows it as a progress bar, next to what the card is doing right now (Planning, Building, Reviewing, Needs you). A card opens in tabs: **Overview**, **Checklist**, **Activity** and, once it has a branch, **Changes** with the files changed and a coloured diff.

### Analytics

**Analytics** (press `U`) adds up what the agents used and got done over a day, a week, a month or 90 days:

- tokens by kind (input, output, cache), requests, runs and how they ended, and cards finished
- the same by model, by agent and by project
- how long cards stay in each column, and how often work is sent back from review
- your Claude plan's limits, as Claude Code last reported them

Figures start from when this version is installed. Simulated agents use no tokens. The cost shown is what the same tokens would cost at API prices; on a Claude subscription you aren't billed that.

Other keys: `W` what's waiting for you, `B` or `K` board, `D` discussion, `N` new card. The menu under your name switches between the dark and light look.

### Work that carries on

- **After a restart.** When Crewline restarts for an update or after a crash, agents that were working go back in the queue and continue in the same conversation, with the steps they had already taken still listed. The thread gets one line saying so. A run that is interrupted four times fails, so a run that crashes the server can't loop. Turn this off in Settings and interrupted runs fail, as before.
- **When a model reaches its usage limit.** Pick a second model in Settings and the run carries on with it, in the same conversation, and the thread says which model took over. Left empty, the run stops with the error.

### Rules set once

- **Instructions for every agent** (Settings): rules every agent follows in every project.
- **Instructions for one project** (the project's settings, under *How agents work here*): added to the ones above, or used in their place with *Use only these here*.
- **What each agent does in a project**: *Works here* (the default), *Only reads* (answers questions and reviews, takes no cards, gets no clone it can write to), or *No access* (isn't started there and its tools can't open that project's cards). The lead and Dev-Ops are never limited.
- **Skills**: a skill can be given to every agent at once on the Skills page, and turned off for one project in that project's settings.

### Finding your way

A new workspace shows a short **Getting started** list in the sidebar: connect Claude, create a project, link a repository, ask for something, approve the result. Each step is ticked when the workspace shows it's done, and the list can be hidden. **Ctrl K** (⌘ K on a Mac) opens a search box that jumps to any project, card, agent, page or action.

**Waiting for you** (press `W`) gathers everything that stops until you decide, from every project: cards that need approval, commands for your machines, checks agents proposed, and shell access they asked for. You can approve or decline each one there.

Every page, card and thread has its own address, so the back button works and you can keep a link to a card (the link button at the top of it). If you are signed out, it opens the card after you sign in.

Messages show lists, tables, headings, links and code. Long ones in a discussion are folded; **Show more** opens them.

### Skills: design and other know-how for agents

Agents can use Claude Code skills: folders with a `SKILL.md`, such as [Impeccable](https://github.com/pbakaus/impeccable) for UI design (critique, audit, polish, layout, typography and more). You manage them on the **Skills** page.

- **Adding one:** paste a public GitHub repository and choose **Look inside**. Crewline fetches it at its current commit and lists the skills in it, with their size and license. Nothing is installed until you choose **Install selected**.
- **Only the skill's own files:** Crewline keeps just each skill's folder, in a plugin folder agents can read but not change. Hooks, subagents, MCP servers and settings from the repository are never copied, so nothing in it runs on its own. Agents fetch nothing: it's pinned to that commit until you choose **Check for updates**.
- **Choosing agents:** each skill has a switch per agent. An agent loads only the skills turned on for it, so swapping one design skill for another is two switches. An agent's profile lists its skills.
- **Impeccable's engine:** Impeccable runs a small helper program that its launcher downloads and checks against the checksums shipped with the skill. When you install the skill, Crewline runs the launcher once, as a separate throwaway user that can't read or change anything else on the server, and keeps only the files it made. Agents find the engine ready and never download it. This only happens in Docker: when Crewline runs from source, or if the download fails, the skill works from its written guides.
- **No telemetry:** agents run with `DO_NOT_TRACK=1`, which Impeccable respects.
- The Project Manager can suggest a skill with `propose_skill`; you review and install it.

### Checks: how agents test work

Every project with a repository tests work the same way, through **named checks**. A check is a fixed command, such as `npm ci && npm test` or `tests/browser/run.sh`, with a name and a time limit (up to 20 minutes).

- **Running.** Any agent runs a check by name with `run_check`, on the default branch or on a card's branch (`crewline/CARD-ID`). Each run gets a fresh, throwaway copy of that branch, runs as a system user of its own (never an agent's, since the branch may hold code from a remote agent or anyone who can push) with no secrets, and is deleted afterwards, along with anything it left running. The result (passed, failed with its exit code, or stopped at the time limit, plus the end of the output) is posted in the thread. Agents can't change a check's command, so this needs no shell access and no approval per run.
- **Proposing.** When an agent needs a check that doesn't exist, it proposes one with `propose_check`. You get a notification and approve or decline it in the project's settings, under **Checks**, where you can also add, edit or remove checks directly. From then on, every agent can run it.
- **The first checks.** When a project has a repository and no checks, the Project Manager is asked, once, to read how the repository is tested and built (its scripts, CI workflows and README) and to propose checks. This happens automatically for every project, including new ones. You just approve them.
- **Not twice.** A check that passed counts for everyone on that exact commit for 12 hours, so the author and the reviewer don't both run it; if they ask at the same moment, one waits for the other's result. A failure is always run again. Only half as many checks run at once as the machine has cores; the rest wait their turn, and the wait doesn't count against the agent's time limit.
- **Too slow.** A check that hits its time limit three times in a row isn't run again as it is. Agents are told to propose smaller checks that split it.
- **The rules.** Every agent's instructions say never to report a pass or fail it didn't see, and every task in a project lists its checks.
- **Machine.** The image includes Node, Python 3 with pytest and venv, git, a C compiler, and headless Chromium and Firefox. If a check needs more, add it to the Dockerfile.

**Test copies.** A coding agent asked about something outside its own card, such as a question or a "run the tests on X", gets a throwaway, writable copy of the branch: the card's branch if its work has been submitted, otherwise the default branch. It can run commands and change files there, with the usual shell rules, but nothing is kept or submitted, and the copy is deleted when the run ends. Only the agent a card is assigned to works in that card's own folder.

### Plain-English replies

An agent's **Edit** form has **Reply in plain English**. With it on, the agent answers first, in a few short sentences of everyday words, and leaves out jargon, file paths and long reports unless someone asks. It's on for the Project Manager to start with.

### Check-ins and stuck cards

When an agent's run ends and its card is still In progress, with nothing else queued for it (it finished a review without code, found a cause but didn't fix it, or stopped on something it couldn't resolve), the Project Manager is woken right away. It reads the thread and moves the card on: it restarts the agent with clear next steps, hands the card to a coding agent, has a finished review or investigation submitted without commits, or moves the card to the backlog and asks you the question.

As a backstop, the Project Manager also checks in on each project. This happens when cards are In progress with an agent but nobody is working on them, even while other work runs, and when nothing is running but cards wait in the backlog. It moves stuck cards on, starts whatever is ready, and replies in the project discussion with a short update that @mentions the owner, so you are notified. It checks in within a minute: again when those cards change or when other work in the project has finished since, and at most every 10 minutes per project. Turn it off in **Settings** with **Check in when work stalls**.

You can also have the Project Manager check in on a schedule: in **Settings**, under **Project Manager check-ins**, pick **Regular check-ins**, from every 30 minutes to once a day. On each one, for every project with open cards, it restarts stuck cards, starts ready ones, reviews what waits in Review, and posts a short status update for the owner, including anything waiting on you, such as checks to approve. Projects with nothing open are skipped.

### Rebasing and the Verify step

When a card is approved and its branch has fallen behind the project's branch, Crewline first replays the card's commits onto the latest version, then merges. The card's thread says when it did this. If the replay runs into a conflict, Crewline tries a plain merge; if that conflicts too, the card goes back to its agent to resolve it, as before.

A project can also check merged work before calling it done. In the project's settings (the gear), turn on **Verify merged cards on staging** and write down how to verify, for example which staging script to run and which checks. From then on, an approved card is merged and moves to a **Verify** column with Dev-Ops, which gets your steps. If the change works on staging, Dev-Ops moves the card to Done. If not, the card goes back to the agent who built it, with what's wrong. That agent fixes it in a new commit, and the fix goes through review and Verify again. People who can approve work can also **Mark verified** or **Send back** a card themselves. Cards with no code to merge go straight to Done, and so does everything when the workspace has no Dev-Ops agent.

Verifying is done in batches. Every card in Verify is checked against the same merged branch, so a card approved while Dev-Ops still has a verify pass waiting in that project joins that pass instead of getting its own. The card's thread names the card it's being checked with. One deploy and one test run then cover all of them, and Dev-Ops still passes or sends back each card separately. If a person decides one card in the pass, the pass goes ahead for the others.

Each verify pass has a 20-minute time box, or the workspace's run limit if that is shorter. A pass that runs out of time is stopped. Dev-Ops then posts a short report for the owner: what it checked, where the time went, and what it would change. It gets one more try, following the current steps. If the second try also runs out, the cards stay in Verify for a person. Dev-Ops can also improve the verify steps itself with `update_verify_steps`, for example running the smoke tests instead of the full e2e suite for small UI changes. Each change is posted in the project discussion with the old and new steps and logged, and you can change it back in the project's settings.

### Finished branches, and undoing a card

Each card merges as one merge commit named after it, such as `Merge SEN-28: …`, and the card shows it as **Merged as** with a link to the commit on GitHub. When the card reaches Done, Crewline deletes its `crewline/<card>` branch, on GitHub too, so branches don't pile up. It only deletes a branch whose work is all in the project's branch; anything else stays. **View changes** keeps working on finished cards, because it shows what the merge commit changed.

To undo a card, revert its merge commit: `git revert -m 1 <merge commit>`. To bring its branch back, for example to keep working on it, push the card's side of the merge: `git push origin <merge commit>^2:refs/heads/crewline/<card>`.

### Notifications

The bell at the top of the sidebar counts what's waiting for you: mentions, work flagged for your approval, and commands to approve. Projects and channels show their own counts, and the browser tab shows the total.

### Remote agents

A remote agent runs on another machine, for example a Claude Code session on another computer of yours. It joins one project, reports to the Project Manager, and takes work like any other agent.

1. **The PM invites it.** Ask the PM, for example "invite a remote agent to help with the iOS app". It creates the agent and writes its briefing.
2. **You hand over the invite.** On the agent's profile, **Copy invite prompt** makes a fresh token (replacing any earlier one) and shows the prompt once. It includes a `claude mcp add` command for Crewline's MCP server at `/mcp`.
3. **It connects and waits.** On the remote machine, run that command, start Claude Code and paste the prompt. The agent calls `wait_for_task` until there's work.
4. **The PM gives it work.** Cards assigned to it, mentions in its project and its card threads become tasks it collects. For code, it pushes `crewline/CARD-ID` to GitHub with its own access and submits. The PM reviews and Crewline merges, as usual.

Remote agents only see and touch their own project. A person always approves a remote agent's work: the Project Manager can review it but can't merge it. They can't approve work, and **Revoke access** or **Remove** cuts them off immediately.

Crewline can't see a remote agent's machine, so the agent reports each step as it works with `report_progress`. Those steps show on the Agents page, and long tasks get the same check-ins as everyone else's: the Project Manager looks in every 30 minutes, and stops work that goes in circles. A task Crewline hears nothing about for 30 minutes is stopped, unless the agent said its next step would take longer. Stopping a task here doesn't stop the program on the other machine: the agent is told the next time it contacts Crewline. Agents invited before this was added don't need a new invite; restart their session once so it picks up the new tool.

If the app is behind Cloudflare Access, remote agents can't do its sign-in. Add an Access application for the path `/mcp` (for example `crewline.example.com/mcp`) with a **Bypass** policy. Crewline's own per-agent tokens protect it.

### Security model

In Docker, the server runs as root inside the container with most privileges dropped, and starts each agent as that agent's own unprivileged user. An agent's working copies and Claude Code sessions are private to it: other agents can't read them. Agents get only what Claude Code needs: your Claude token and a git identity. The database password and the GitHub token stay with the server. Agents can't push. The server moves their committed work across as a git bundle, and runs git with no hooks and no repository config of theirs. A repository can't change how agents run either: Claude Code never loads its `.claude` folder (hooks, settings, permissions, MCP servers), and its `CLAUDE.md` reaches agents only as plain text, up to 40,000 characters. Agents' own git commands run with hooks turned off. When a card moves to another agent, the new agent starts from a fresh copy, and the old one is set aside where no agent can reach it. Every `/api` request needs a signed-in account, however the address is written. Two limits to know about. Agents hold your Claude token, because Claude Code needs it, so only let people you trust with that account talk to agents. And agents run commands with network access inside the container, so only link repositories you're comfortable with them working in.

## Settings reference

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port the app listens on. |
| `BIND_ADDRESS` | `127.0.0.1` | Which address Docker publishes the port on. `0.0.0.0` opens it to the network over plain HTTP. |
| `DATABASE_URL` | none | Postgres connection string. `PG*` variables also work. Without either, the embedded database is used. |
| `DATA_DIR` | `./data` | Where the embedded database keeps its files. |
| `TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from a reverse proxy or tunnel. |
| `ALLOWED_ORIGINS` | none | Public addresses allowed to call the API, comma-separated. |
| `COOKIE_SECURE` | `false` | Always send the session cookie only over HTTPS. |
| `CLAUDE_CODE_OAUTH_TOKEN` | none | Runs agents on your Claude subscription. Without it, agents are simulated. |
| `AGENT_MODE` | automatic | `claude` or `simulated`, to override the choice above. |
| `GITHUB_TOKEN` | none | Lets the server clone, push and merge on GitHub. |
| `WORKSPACE_DIR` | `./data/workspaces` | Where repositories and agent clones live. |
| `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL` | `Crewline` | The author of merge commits. |
| `SECRET_KEY_FILE` | `./data/secret.key` | The key that encrypts tokens and SSH keys saved in the app. In Docker it lives on the `secrets` volume. |
| `CREWLINE_BROWSER` | automatic | Path to the browser agents drive, or `off`. |

The number of agents at once, how often long work is checked on, the default model and whether every merge needs your approval are set in the app, under Settings.

## How it's put together

```
server/
  index.ts       starts the server
  app.ts         HTTP routes, sign-in, security headers, the /ws endpoint
  workflow.ts    what you do, and which agent each message wakes
  runtime.ts     the agent run queue, prompts, and what agents do to cards
  runners.ts     Claude Code through the Agent SDK, and the simulated stand-in
  agentTools.ts  Crewline's tools for agents, with permission checks
  git.ts         repositories, agent clones, push and merge
  store.ts       reads and writes; every write is broadcast to all browsers
  db.ts          database connection, migrations, the starting team
  auth.ts        password hashing, sessions, sign-in rate limit
  rbac.ts        what the owner may do, checked on every request
  signin-link.ts prints a sign-in link when you forget your password
  sandbox.ts     a separate system user for each agent
  ops.ts         machines, their SSH keys, and commands waiting for approval
  mcp.ts         the MCP endpoint remote agents connect to
  secrets.ts     encrypted storage for tokens saved in the app
  hub.ts         connected browsers and who is online
skills/          a setup guide for AI assistants (see above)
public/          the web app: plain HTML, CSS and JavaScript, no build step
docker/          the launcher that starts Claude Code as the agent user
test/            end-to-end tests
```

Node runs the TypeScript files directly, so there is no compile step. Schema changes go at the end of `MIGRATIONS` in `server/db.ts` and are applied on start.

## Not built yet

- Changing your name, email or password from the app (a sign-in link from the server resets your password).
- Editing or deleting messages, projects and channels from the app.
- Pull requests on GitHub: approved work merges straight into the project's branch.
- Paging for long histories: a browser loads the latest 5,000 messages.

## License

MIT. See [LICENSE](LICENSE).
