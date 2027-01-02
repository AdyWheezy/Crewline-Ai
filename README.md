# Crewline

Direct a crew of coding agents from any vendor: you ask for something, they build it, and you merge it once it is shown to work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img alt="Crewline in a browser. On the left, a sidebar with what needs you, the projects and the crew. In the middle, a project's chat, where an agent says what it built and a card shows that the work is ready to merge, with the proof above the Merge button. On the right, the project's open tasks." src="docs/images/chat-light.png">
</picture>

> **This is an alpha.** Claude has done one small job with a real account. Codex and OpenCode are only tested against stand-ins so far. Other engines are experimental. Crewline has only been run on Windows 11 so far, not on Linux or macOS.

## Why it exists

Coding agents say they are done when they aren't. Then you read every line yourself, or find out later.

In Crewline an agent's word doesn't count. Plain code runs the checks you approved, on the exact commit the agent handed in. Then you see whether each thing you asked for is shown to work, with the proof beside the Merge button.

## Try the demo

You need [Node](https://nodejs.org) 24.15 or newer and [Git](https://git-scm.com) 2.45 or newer. Crewline is not on npm yet, so you run it from source. The package called `crewline` there is another project.

```
git clone --branch v2 <the address of this repository> crewline
cd crewline
npm ci
npm run build
npm run demo
```

Your browser opens on the project's chat. Pick "Add due dates to tasks and fix the failing test", then choose Ask. You approve a plan, answer a question and merge the result, all in the chat.

The agents follow a script, so it needs no account and uses no AI. The branches, test runs and merges are real, in a small sample project.

## Use it on your project

```
npm start
```

1. **Get an engine ready.** Crewline shows which ones it found, and the command to install or sign in to the others.
2. **Add your project**, from a folder or the address of a repository.
3. **Approve the checks.** Crewline suggests commands such as `npm test`, and runs none before you approve it.
4. **Ask for something small.**

[Getting started](docs/getting-started.md) goes through each step.

## Engines

An engine is the program that runs an agent. Crewline starts the one you installed, with your own sign-in, or with an API key you save. It never asks for a subscription token.

| Engine | How you sign in | Support |
| --- | --- | --- |
| Claude | `claude auth login`, or an Anthropic key | Supported, not yet tried live |
| Codex | `codex login`, or an OpenAI key | Supported, not yet tried live |
| OpenCode | `opencode auth login`, a key, or a model on your own computer | Supported, not yet tried live |
| Antigravity, Gemini CLI, GitHub Copilot, Qwen Code, Goose, Cursor | In the program itself | Experimental |
| Any program that speaks the Agent Client Protocol | In the program itself | Experimental |

Models in Ollama or LM Studio run through OpenCode. You can mix engines, for example one to build and another to review. See [Engines](docs/engines.md).

## What you see

Each project has a chat. You ask for work there, the crew answers there, and whatever needs you is asked there: a plan to approve, a question, a merge. A job opens beside the chat with its plan, its work, its changes and its review.

The live map shows who is working on what at this moment: every agent's terminal on one side, every open task on the other, and a line between an agent and its task. A dashed line is work that waits for you.

<img alt="The live map. On the left, four agents; one of them shows the commands it is running. A glowing line joins it to the task it is building, in the list of a project's open tasks on the right." src="docs/images/map-dark.png">

## How a job goes

1. **Plan.** Bigger requests become up to seven tasks. Each says what must be true at the end, and how that will be shown. You can change the plan before it starts.
2. **Build.** Each task has one agent, one folder and one branch. Agents ask when only you can decide.
3. **Prove.** Crewline runs your checks in a clean copy of that commit. If they fail, the agent gets the output and tries again, a limited number of times.
4. **Review.** A second agent looks for real defects. When it says that a check fails, Crewline runs that check itself.
5. **Merge.** Crewline combines the work with the latest version, runs the checks again, and only then moves your branch.

By default, small and low-risk work that is shown to work merges by itself, and the rest waits for you. You can choose to approve every merge. Any merge can be undone. See [Jobs](docs/jobs.md).

## What it won't do

- **Write code by itself.** You need an engine with a plan, a key or a local model.
- **Let an agent approve or merge.** Nothing a model writes can do that.
- **Go round in circles.** Every retry is counted, and then a person decides.
- **Report on you.** There is no tracking and no hosted service. Once a day it asks GitHub for the newest version, and you can turn that off. Your data is in one folder on your computer.
- **Prove what your checks don't cover.** Without good checks, more work waits for you.

## Safety

Agents run commands, and by default they can reach everything your account can. Separate work folders keep them out of each other's way, but they are not a wall. Your code goes to the model service you choose. For work nobody watches, or code you don't trust, use a container and read [Security](docs/security.md) first.

## For a team

```
npm start -- --team --origin https://crewline.example.com --trust-proxy
```

Put a proxy with HTTPS in front, and invite people as viewers, members or admins. See [Running it for a team](docs/team.md).

## Put it on a server

On a Linux server with Docker, and a domain that leads to it:

```
git clone --branch v2 <the address of this repository> crewline
cd crewline
sh deploy.sh
```

It asks for the domain and the engines you want, sets up HTTPS, and prints the link that makes you the owner. Every change to Crewline tries it with real Docker on Linux, but without a domain. HTTPS has not been tried on a real server yet. [Deploying](docs/deploy.md) goes through every step, also for a server without Docker.

## Keep it up to date

Crewline looks on GitHub once a day and tells you when there is something newer. Choose "Update" under Settings, About: it builds and tries the new version beside the old one, saves your data, and changes over. If the new one doesn't start, it goes back by itself. With Docker, run `sh deploy.sh update` instead. You can turn the daily look off. See [Updating](docs/deploy.md#update).

## Documentation

[Getting started](docs/getting-started.md) · [Engines](docs/engines.md) · [Jobs](docs/jobs.md) · [Deploying and updating](docs/deploy.md) · [Teams](docs/team.md) · [Configuration](docs/configuration.md) · [Security](docs/security.md) · [Troubleshooting](docs/troubleshooting.md) · [Coming from version 1](docs/from-v1.md) · [How it works inside](ARCHITECTURE.md) · [Changes](CHANGELOG.md)

## Contributing

Reports of what happened with a live engine, or on Linux or macOS, help most right now. [Contributing](CONTRIBUTING.md) explains the setup, and how to add an engine or a check. Report a weakness in private, as [described here](SECURITY.md).

## Licence

[MIT](LICENSE)
