# Security

Crewline starts programs that write and run code.

## What can go wrong

- **An agent is tricked** by a file, an issue or a web page into doing something you never asked for.
- **A repository is hostile.** Its tests and build scripts run code of their own.
- **A web page in another tab** tries to use your Crewline.
- **Somebody on your team** tries to do more than their role allows.

## What Crewline protects

- **Merging.** Agents can't approve or merge. Each run gets a token that opens only its own tools, works only from this computer, and stops working when the run ends.
- **Your secrets.** Agents don't get the server's environment, git credentials or saved keys, except the key of the model service they use. Saved keys are encrypted with `secret.key`, which is not in the database or its backups. Text that looks like a key is hidden in logs.
- **The page.** Requests must name an address Crewline knows, and changes must come from its own page. Text from agents is shown, never run.
- **Roles.** The server checks every action against the person's role. Sign-in links work once and expire.
- **Files.** On Linux and macOS, only the account Crewline runs as can open the database, its backups and `secret.key`.

## What it does not protect

- **Your computer, with the default setting.** Agents run as you. Separate work folders don't stop one that means harm: it could read your files and Crewline's data, and so act as you.
- **A command you allow.** Approval questions are guard rails, not walls.
- **What agents send out.** Crewline doesn't limit their network, and your code goes to the model service you choose.
- **Your sign-in, from other servers on this computer.** Browsers send cookies to every port, so a page another local program serves, such as an app an agent started, could copy your sign-in. Open those in a private window.
- **Command lines.** Other accounts on this computer may see an agent's instructions there, but not its token. Your sign-in link is there briefly when Crewline opens the browser. `--no-open` avoids that.
- **A folder others can open on Windows.** Give `--data` one that only you can open.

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
2. Have the proxy pass on the `Host` header and WebSocket connections, and add the caller to `X-Forwarded-For`.
3. Use `--trust-proxy` only when everybody comes through that proxy.
4. Open the setup link from the log yourself. Whoever uses it first is the owner.
5. Never use plain HTTP over a network. Others on it could read your sign-in.
6. Use a computer that holds nothing else of value.

Back up with `crewline backup <file>`, and keep `secret.key` somewhere else. With both, anyone can read your saved keys.

## If something goes wrong

Stop Crewline, and replace the keys you saved in it and those the agents' own programs use.

## Reporting a problem

Please report a weakness in private, through the Security tab of the project page, not in an open issue.
