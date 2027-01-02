# Running it for a team

One Crewline can serve several people. They share its projects, crew and engines.

Read [Security](security.md) first. Agents run commands on this server, so use a computer that holds nothing else of value.

Team mode, invites, backup and restore have been tried on Windows 11. The container starts, updates and restores a backup on Linux in our automatic tests. HTTPS and the proxy examples have not been tried on a real server yet. If you run it there, please tell us how it went.

## Start it

**On a server with Docker, one command does all of this**, HTTPS included: see [A server with Docker](deploy.md#a-server-with-docker). The rest of this part is for doing it yourself.

Crewline listens only to its own computer. A proxy on the same computer takes care of HTTPS and passes requests on:

```
crewline start --team --origin https://crewline.example.com --trust-proxy --no-open
```

- `--origin` is the exact address people open. Others are refused.
- `--trust-proxy` is only right when everybody comes through the proxy.

With `--origin`, Crewline never moves to another port, because the proxy wouldn't find it. If 4747 is taken, it stops and says so. Give another with `--port`, and change the proxy to match. When it starts, it prints the address the proxy should lead to.

Crewline prints a link with a setup code. Open it yourself: whoever uses it first becomes the owner. It works once, for 24 hours. Starting again makes a new one.

[A server without Docker](deploy.md#a-server-without-docker) keeps it running as a service.

### Your own proxy

With Caddy:

```
crewline.example.com {
    reverse_proxy 127.0.0.1:4747
}
```

Caddy gets the certificate, and passes on everything Crewline needs by itself.

With nginx:

```
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name crewline.example.com;
    ssl_certificate     /etc/ssl/crewline.pem;
    ssl_certificate_key /etc/ssl/crewline.key;
    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:4747;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

The `map` part belongs outside `server`. `client_max_body_size` makes room for attached files.

## Roles

| Role | What they can do |
| --- | --- |
| Viewer | See everything, and change nothing |
| Member | Ask for work, answer, and approve merges |
| Admin | Also change projects, checks, agents, people and settings, say that a broken branch works again, and go past the daily budget |
| Owner | Also set up engines and keys, and update Crewline, because those run programs on the server |

Everybody can see every project. If some people shouldn't, run a second Crewline for them.

## Invite people

Go to Settings, People, "Invite someone". Choose a role, and send the link yourself, because Crewline sends no email. It works once, for 7 days, and only while you are still an admin or the owner.

People sign in with their email address and a password of at least 12 characters. If somebody is locked out, an admin can make a sign-in link for them. For the owner, run this on the server:

```
crewline link owner@example.com
```

## In a container

See [A server with Docker](deploy.md#a-server-with-docker). Three things are different there:

- No engine is in the image unless you name it, when `sh deploy.sh` asks or with `--engines`.
- There is no browser inside, so save an API key for each engine under Settings, Keys.
- Never give the container the Docker socket or your home folder.

## Backup

With Docker, `sh deploy.sh backup` copies everything below at once. Otherwise, this works while Crewline is running:

```
crewline backup crewline-backup.db
```

It saves the database, and refuses to replace a file that exists. Copy two more things from the data folder, which is `.crewline` in your home folder unless you chose another:

| What | Why |
| --- | --- |
| `secret.key` | Opens the keys you saved. Keep it apart from the backup, because with both anyone can read them |
| `files` | What people attached to jobs |

Your code is not in the backup. Merged work is in your own repository. Work that isn't merged yet is in the `git` folder, so copy the whole data folder while Crewline is stopped if you need that too.

## Restore

With Docker: `sh deploy.sh restore backups/<name>`. Otherwise:

1. Stop Crewline.
2. Make a new, empty folder.
3. Put the backup in it under the name `crewline.db`, with `secret.key` and `files` beside it.
4. Start Crewline with `--data` and that folder.

People, jobs, settings and saved keys are back. Without `secret.key`, save your keys again. A project in a folder needs that folder in the same place. Work that wasn't merged may have to start again.

## Update

The owner can do it from Settings, About. With Docker it is `sh deploy.sh update`. Tell your team before, because agents stop for a moment. See [Updating](deploy.md#update), and read [what changed](../CHANGELOG.md).
