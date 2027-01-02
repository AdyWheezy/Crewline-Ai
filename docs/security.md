# Security

Crewline starts programs that write and run code.

## What can go wrong

- **An agent is tricked** by a file, an issue or a web page into doing something you never asked for.
- **A repository is hostile.** Its tests and build scripts run code of their own.
- **A web page in another tab** tries to use your Crewline.
- **Somebody on your team** tries to do more than their role allows.

## What Crewline protects

- **Merging.** Agents can't approve or merge, and what they say about their work proves nothing. Work that changes settings or scripts your checks may use never merges by itself. Each run gets a token that opens only its own tools, works only from this computer, and stops working when the run ends.
- **Your secrets.** Agents don't get the server's environment, git credentials or saved keys, except the key of the model service they use. Saved keys are encrypted with `secret.key`, which is not in the database or its backups. Saved keys, and text that looks like a key, are hidden in what agents say and in logs.
- **Your checks.** Crewline runs only commands that a person approved. A reviewer can add the path of one test file to a check, and nothing else.
- **The page.** Requests must name an address Crewline knows, and changes must come from its own page. Text from agents is shown, never run.
- **Your sign-in, from other servers on this computer.** Browsers send a cookie to every port, so a page that another program serves, such as an app an agent started, gets to see yours. Crewline also wants a key that only its own pages can read. The cookie alone opens nothing but attached files, and their addresses can't be guessed.
- **Roles.** The server checks every action against the person's role, and every answer to a question too. Sign-in links work once and expire. Invites and links that somebody made stop working when that person is removed or gets a lesser role.
- **Files.** On Linux and macOS, only the account Crewline runs as can open the database, its backups and `secret.key`.

## What it does not protect

- **Your computer, with the default setting.** Agents run as you. Separate work folders don't stop one that means harm: it could read your files and Crewline's data, and so act as you.
- **A command you allow.** Approval questions are guard rails, not walls.
- **What agents send out.** Crewline doesn't limit their network, and your code goes to the model service you choose.
- **Command lines.** Other accounts on this computer may see an agent's instructions there, but not its token. Your sign-in link is there briefly when Crewline opens the browser. `--no-open` avoids that.
- **A folder others can open on Windows.** Give `--data` one that only you can open.
- **Where updates come from.** Updating runs new code from the repository you cloned, so it is as safe as that repository. Crewline never updates by itself: the owner starts it, for exactly the version that was shown.

## Isolation levels

| Level | What it means | Good for |
| --- | --- | --- |
| `local` | Agents run as you and reach everything you can. The default. | Your own projects, while you keep an eye on them |
| `container` | Set by the container image. Agents reach the container and the network, not the rest of the computer. They can still reach Crewline's data and each other's work. | Work nobody watches |
| `user` | Each workspace has its own system user, which can't read Crewline's data or other agents' work. Needs Linux, with Crewline running as root. | Several projects on one server |

Choosing `container` yourself, outside a container, protects nothing. Never give the container the Docker socket or your home folder.

## Running it on a server

Crewline listens only to its own computer unless you say otherwise. To let others in, put a proxy with HTTPS in front:

```
crewline start --team --origin https://crewline.example.com --trust-proxy
```

1. Name the exact address people open with `--origin`. Others are refused.
2. Crewline then stays on one port, 4747 unless you give `--port`, and stops if that is taken. Point the proxy there.
3. Have the proxy pass on the `Host` header and WebSocket connections, and add the caller to `X-Forwarded-For`.
4. Use `--trust-proxy` only when everybody comes through that proxy.
5. Open the setup link from the log yourself. Whoever uses it first is the owner.
6. Never use plain HTTP over a network. Others on it could read your sign-in.
7. Use a computer that holds nothing else of value.

Back up with `crewline backup <file>`, and keep `secret.key` somewhere else. With both, anyone can read your saved keys.

## If something goes wrong

Stop Crewline, and replace the keys you saved in it and those the agents' own programs use.

## Reporting a problem

Please report a weakness in private, through the Security tab of the project page, not in an open issue.
