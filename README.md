# Crewline

Direct a crew of coding agents from any vendor: you ask for something, they build it, and you merge it once it is shown to work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/now-dark.png">
  <img alt="Crewline in a browser. On the left, the jobs that need you and the ones that are moving. On the right, one job with the decision it waits for at the bottom." src="docs/images/review-light.png">
</picture>

> **This is an alpha.** Claude has done one small job with a real account. Codex and OpenCode are only tested against stand-ins so far. Other engines are experimental. Crewline has only been run on Windows 11 so far, not on Linux or macOS.

## Why it exists

Coding agents say they are done when they aren't. Then you read every line yourself, or find out later.

In Crewline an agent's word doesn't count. Plain code runs the checks you approved, on the exact commit the agent handed in. Then you see whether each thing you asked for is shown to work, with the proof beside the Merge button.

## Try the demo

You need [Node](https://nodejs.org) 24.15 or newer and [Git](https://git-scm.com) 2.45 or newer. Crewline is not on npm yet, so you run it from source. The package called `crewline` there is another project.

```
git clone <the address of this repository> crewline
cd crewline
npm ci
npm run build
npm run demo
```

Your browser opens. Pick "Add due dates to tasks and fix the failing test", then choose Ask. You approve a plan, answer a question and merge the result.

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
- **Report on you.** There is no tracking and no hosted service. Your data is in one folder on your computer.
- **Prove what your checks don't cover.** Without good checks, more work waits for you.

## Safety

Agents run commands, and by default they can reach everything your account can. Separate work folders keep them out of each other's way, but they are not a wall. Your code goes to the model service you choose. For work nobody watches, or code you don't trust, use a container and read [Security](docs/security.md) first.

## For a team

```
npm start -- --team --origin https://crewline.example.com --trust-proxy
```

Put a proxy with HTTPS in front, and invite people as viewers, members or admins. See [Running it for a team](docs/team.md). There is a `Dockerfile` and a `compose.yaml`, but the image has not been built and tried yet.

## Documentation

[Getting started](docs/getting-started.md) · [Engines](docs/engines.md) · [Jobs](docs/jobs.md) · [Teams](docs/team.md) · [Configuration](docs/configuration.md) · [Security](docs/security.md) · [Troubleshooting](docs/troubleshooting.md) · [Coming from version 1](docs/from-v1.md) · [How it works inside](ARCHITECTURE.md) · [Changes](CHANGELOG.md)

## Contributing

Reports of what happened with a live engine, or on Linux or macOS, help most right now. [Contributing](CONTRIBUTING.md) explains the setup, and how to add an engine or a check. Report a weakness in private, as [described here](SECURITY.md).

## Licence

[MIT](LICENSE)
