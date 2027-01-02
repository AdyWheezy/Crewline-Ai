# Configuration

Crewline needs no settings file. What belongs to starting it is given on the command line or in the environment. Everything else is in the interface.

A flag wins over a variable, and a variable wins over the default.

## Commands

| Command | What it does |
| --- | --- |
| `crewline` or `crewline start` | Starts Crewline. If it is already running with the same data, you get a sign-in link |
| `crewline demo` | Starts the demo, with its own data |
| `crewline link [email]` | Makes a sign-in link, which works once. Crewline must be running |
| `crewline doctor` | Checks Node, Git, the data folder and your engines. `--json` prints it for programs |
| `crewline backup <file>` | Saves the database while Crewline is running |
| `crewline update` | Changes to the newest version on GitHub, while Crewline is stopped. `--check` only looks. See [Updating](deploy.md#update) |
| `crewline version` | Shows the version |
| `crewline help` | Shows the commands and flags |

Without the installed command, write `npm start --` in place of `crewline`, in Crewline's folder. For example, `npm start -- doctor`. The commands that Crewline prints itself are already written the way you started it.

`link`, `doctor` and `backup` look in the usual data folder. If you chose another, give them the same `--data`. For the demo, add `--demo`.

## Flags and variables

| Flag | Variable | Default | What it does |
| --- | --- | --- | --- |
| `--port <number>` | `CREWLINE_PORT` | 4747, or the next free one | The port. If you choose one, or give `--origin`, and it is taken, Crewline stops and says so |
| `--host <address>` | `CREWLINE_HOST` | `127.0.0.1` | The address to listen on. `0.0.0.0` means every network, and others then also need `--origin` |
| `--data <folder>` | `CREWLINE_DATA_DIR` | `.crewline` in your home folder | Where Crewline keeps everything |
| `--origin <address>` | `CREWLINE_ORIGINS` | None | The full address people open, such as `https://crewline.example.com`. Repeat the flag for more, or put commas between them in the variable |
| `--team` | `CREWLINE_EDITION=team` | `solo` | Several people, with passwords and roles |
| `--trust-proxy` | `CREWLINE_TRUST_PROXY` | Off | Takes the caller's address from the proxy. Only for when everybody comes through one |
| `--isolation <level>` | `CREWLINE_ISOLATION` | `local` | How agents are kept apart: `local`, `user` or `container`. [Security](security.md#isolation-levels) explains them |
| `--demo` | `CREWLINE_DEMO` | Off | The same as the `demo` command |
| `--demo-speed <number>` | `CREWLINE_DEMO_SPEED` | 1 | How fast the demo goes, from 0.01 to 1000. `--speed` is the same |
| `--reset` | | | Starts the demo with fresh data. Only for the demo |
| `--no-open` | | | Doesn't open the browser |
| `--json` | | | For `doctor` |
| `--check` | | | For `update`: only says whether there is something newer |
| `--help`, `--version` | | | The same as those commands. `-h` and `-v` for short |
| | `CREWLINE_WEB_DIR` | Found by itself | The folder with the built interface |

For a variable that is on or off, use `true` or `false`.

The demo keeps its data in `.crewline-demo` in your home folder. With `CREWLINE_DATA_DIR` set, it uses the folder `demo` inside that one.

Crewline also leaves your browser alone when it runs over SSH, in an automated build, without a screen, or with a `--host` other computers can reach.

## What agents get from your environment

Agents don't get Crewline's environment. Besides what programs need to run at all, these are passed on:

- for a network proxy: `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY`
- for certificates of your own: `NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `SSL_CERT_FILE` and `SSL_CERT_DIR`
- with `local` isolation, where the engines keep their sign-in: `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_GIT_BASH_PATH`, `CODEX_HOME`, `OPENCODE_CONFIG_DIR` and the `XDG_` folders

API keys in your environment are not passed on. Save them under Settings, Keys.

## The data folder

| What | Holds |
| --- | --- |
| `crewline.db` | Jobs, people, settings and history. While Crewline runs there are two more files beside it, which belong to it |
| `secret.key` | Opens the keys you saved |
| `git` | Crewline's copies of your projects, and unfinished work |
| `files` | Attached files |
| `backups` | The database from before each of the last five updates |

To remove Crewline, delete this folder and the one you installed from. Your repositories are not in either.

## In the interface

- **Settings, How the crew works:** how many agents work at once, when an agent counts as quiet, the daily budget, how long the steps of finished runs are kept, and instructions for every agent.
- **Settings, About:** whether everything is in place, updates, and whether Crewline looks for them once a day.
- **Settings, Keys:** GitHub, Anthropic, OpenAI, Google and model servers.
- **A project's settings:** checks, the setup command, [when it checks with you](jobs.md#check-with-me-on), protected paths, how work is merged, and what agents should know.

Agents also read an `AGENTS.md` in your repository.
