# Deploying and updating

Choose the one that fits. All three update from GitHub, and all three go back by themselves if a new version doesn't start.

| | Good for | You need |
| --- | --- | --- |
| [Your own computer](#your-own-computer) | Trying it, and working alone | Node and Git |
| [A server with Docker](#a-server-with-docker) | A team, or work that goes on while your computer is off. **Start here for a server** | Docker, and a domain if others should reach it |
| [A server without Docker](#a-server-without-docker) | Linux servers where you don't want Docker | Node, Git and systemd |

**What has been tried.** The first has been used on Windows 11, and its updates have been rehearsed there, with a good version and a broken one. The Docker one is tried on Linux with every change to Crewline: setting it up, an update that works, one that doesn't start, and putting a backup back. That is without a domain, so HTTPS has not been tried. The one without Docker has not been tried at all. If you use either, please tell us how it went.

Crewline starts programs that write and run code. Before you put it on a server, read [Security](security.md), and use a server that holds nothing else of value.

## Your own computer

You need [Node](https://nodejs.org) 24.15 or newer and [Git](https://git-scm.com) 2.45 or newer.

```
git clone --branch v2 <the address of this repository> crewline
cd crewline
npm ci
npm run build
npm start
```

Your browser opens, and you are signed in. [Getting started](getting-started.md) goes on from there.

`--branch v2` is needed until version 2 is on the main branch. Without it you get version 1.

## A server with Docker

### 1. Get a server

Any Linux server with 2 GB of memory or more will start it. Agents run your builds and tests there, so give it what those need. 4 GB and 20 GB of disk is a sensible start.

Install [Docker](https://docs.docker.com/engine/install/) and Git. Check both:

```
docker compose version
git --version
```

### 2. Point a domain at it

Skip this if only you will use it.

1. At the company where you have your domain, add an `A` record, such as `crewline.example.com`, with the server's address.
2. Open ports 80 and 443 in the server's firewall, and in the one of your hosting company. Leave 4747 closed.
3. Wait until `ping crewline.example.com` shows the server's address.

### 3. Start it

```
git clone --branch v2 <the address of this repository> crewline
cd crewline
sh deploy.sh
```

It asks for two things: the domain, and which agent programs to put in. Then it builds Crewline, gets a certificate, starts everything, and prints a link. If Docker needs it, write `sudo sh deploy.sh`.

To be asked nothing:

```
sh deploy.sh --domain crewline.example.com --engines "claude codex"
```

**Open the link it prints right away.** Whoever opens a setup link first is the owner.

Without a domain, Crewline answers only on the server itself. Run this on your own computer, and then open the printed link there:

```
ssh -N -L 4747:127.0.0.1:4747 you@your-server
```

### 4. Connect an engine

There is no browser inside the container, so save an API key under Settings, Keys. Then add a project by its address, such as `https://github.com/you/your-project.git`. A private one also needs a GitHub token there.

### Looking after it

| Command | What it does |
| --- | --- |
| `sh deploy.sh update` | Changes to the newest version |
| `sh deploy.sh backup` | Copies the data into `backups`, in this folder |
| `sh deploy.sh restore backups/<name>` | Puts a copy back. What was there is kept beside it |
| `sh deploy.sh link` | Prints a new sign-in link for the owner |
| `sh deploy.sh logs` | Shows what Crewline says. Ctrl+C leaves it running |
| `sh deploy.sh stop` | Stops it. `sh deploy.sh` starts it again |

Run `sh deploy.sh` again to change the domain or the agent programs. It keeps the rest. Crewline starts again by itself when the server does.

To change something else, write it in `.env` in this folder, and run `sh deploy.sh` again. Don't edit `compose.yaml`, because then updates stop and ask you to put it back.

| In `.env` | What it does |
| --- | --- |
| `CREWLINE_PORT=5000` | Another port on the server, when 4747 is taken |
| `TZ=Europe/Paris` | Your time zone |

For a language other than JavaScript, make an image of your own that starts with `FROM crewline`.

If the server already has a proxy for HTTPS, start it with `sh deploy.sh --proxy crewline.example.com`, and lead your proxy to `127.0.0.1:4747`. [Your own proxy](team.md#your-own-proxy) has examples.

## A server without Docker

Here agents run as the account Crewline runs as, and can read its data. Give Crewline an account of its own, as below, and nothing else of value.

You need Node 24.15 or newer, and Git 2.45 or newer. Debian 13 has a new enough Git. Ubuntu 24.04 doesn't. Node has to be somewhere every account can run it, such as `/usr/local/bin`, and not in your home folder.

```
sudo useradd --system --create-home --home-dir /srv/crewline --shell /bin/bash crewline
sudo -iu crewline
git clone --branch v2 <the address of this repository> app
cd app
npm ci
npm run build
exit
```

Set it up as a service, and change the address in the file to yours:

```
sudo cp /srv/crewline/app/deploy/crewline.service /etc/systemd/system/
sudo nano /etc/systemd/system/crewline.service
sudo systemctl enable --now crewline
sudo journalctl -u crewline -n 40
```

The last one shows the setup link. Before you open it, put a proxy with HTTPS in front. With [Caddy](https://caddyserver.com/docs/install), this is all of `/etc/caddy/Caddyfile`:

```
crewline.example.com {
    reverse_proxy 127.0.0.1:4747
}
```

Then `sudo systemctl reload caddy`. Install the agents' programs for the same account, after `sudo -iu crewline`, and sign in to them there. Crewline looks in `/srv/crewline/.local/bin` and the usual places.

For other commands, name the data folder:

```
sudo -iu crewline
cd app
npm start -- link --data /srv/crewline/data
```

## Update

Crewline looks once a day whether the branch it came from on GitHub has anything newer. When it has, admins see it in the sidebar. Settings, About shows what changed. Looking changes nothing.

It asks GitHub only for the newest version, and sends nothing about you or your work. You can turn it off there, and still choose "Look now".

### From the page

This is for Crewline on your own computer or a server without Docker. Go to Settings, About, and choose "Update". Only the owner can, because it replaces the program on the server.

1. The new version is downloaded, built and tried out in a folder of its own. This takes a few minutes, and you can go on working.
2. Agents that are working stop, with their work saved.
3. Crewline saves a copy of the database.
4. The new version starts, and agents carry on. The page comes back by itself.

If a step fails, nothing changes. If the new version doesn't start, Crewline goes back to the one before it, with the data from step 3.

It won't update when files in its folder were changed by hand or the folder has commits of its own. It says so, and leaves them alone.

### From a terminal

Stop Crewline first, and then:

```
npm start -- update
```

`npm start -- update --check` only looks.

### With Docker

A container can't replace itself, so the page shows this command. Run it on the server, in Crewline's folder:

```
sh deploy.sh update
```

It saves the database, builds the new version while the old one runs, and changes over. If the new one doesn't start, it goes back.

To do it every night, add this with `crontab -e`, for an account that may use Docker:

```
0 4 * * * cd /home/you/crewline && sh deploy.sh update >> update.log 2>&1
```

You then run whatever is newest without having seen it.

### Going back later

The copies from before each update are in `backups` in the data folder. The last five are kept. An older version can't read data from a newer one, so go back with both:

1. Stop Crewline.
2. Run `git reset --keep <the version you want>`, `npm ci` and `npm run build`. With Docker, run `git reset --keep <the version you want>` and `docker compose build`.
3. Put the copy in the data folder as `crewline.db`, in place of the one there. Remove `crewline.db-wal` and `crewline.db-shm` if they are there.
4. Start Crewline. With Docker, run `docker compose up -d`.

### If you have your own copy

Crewline follows whatever its folder follows. Clone your fork, and it updates from your fork. Each `git push` to that branch is then a new version for your Crewline.

## When something is wrong

| What you see | What to do |
| --- | --- |
| The browser says the connection isn't private, or nothing answers | The domain doesn't lead to this server yet, or port 80 or 443 is closed. `docker compose logs https` says which |
| "This address isn't one Crewline knows" | You opened another address than the one you gave. Run `sh deploy.sh --domain` with the right one |
| The setup link has expired | It works once, for 24 hours. `docker compose restart crewline`, and then `sh deploy.sh logs` shows a new one |
| Docker doesn't answer | Use `sudo`, or start it with `sudo systemctl start docker` |
| The build stops without saying why | Most often too little memory. 2 GB is the least |
| "Files here were changed by hand" | `git status` shows which. `git checkout -- <file>` puts one back, and your change is gone |
| Updating says it could not reach GitHub | The server has no way out, or the repository is private and git has no access to it from there |

More in [Troubleshooting](troubleshooting.md).
