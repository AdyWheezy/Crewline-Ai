# Contributing

Thank you for helping. These help most right now:

- Use Crewline with a live engine, and tell us what happened with the "Engine report" form.
- Run it on Linux or macOS, and report what breaks.
- Fix a bug, or add a test for one.

For anything bigger, open an idea first, so that nobody works for nothing. There is no agreement to sign, and no sign-off is needed on commits. What you send is under the [MIT licence](LICENSE).

## Set up

You need Node 24.15 or newer and Git 2.45 or newer. In your copy of this repository:

```
npm ci
npm run build
npm run dev -- demo
```

The last one starts the demo, and starts the server again or updates the page when you save a file. `npm run dev` does the same without the demo. Both keep their data in `data`, apart from the Crewline you work with.

## Before you send it

```
npm run check
```

This runs the type check, lint, tests, build and size limit. If you changed something people see, also run these:

```
npx playwright install chromium
npm run e2e
```

Changes to installing or starting need `npm run try-package`, which installs the packed version and runs the demo with it.

## How the code is laid out

| Folder | What it holds |
| --- | --- |
| `packages/protocol` | Types, the rules for what may happen next, and what counts as proof. No input or output |
| `packages/adapters` | One folder for each engine, and the demo |
| `packages/server` | The database, Git, checks, the supervisor, and everything a browser talks to |
| `packages/web` | The interface |
| `packages/crewline` | What gets published, made by the build |
| `e2e` | Tests in a real browser |

Lint keeps these apart: a package may only import the ones it is allowed to. [How Crewline works](ARCHITECTURE.md) explains the ideas behind it.

Node runs the TypeScript as it is, so there is no build while you work on the server. That means:

- only syntax that can be removed: no `enum`, no parameter properties
- `import type` for types
- `.ts` at the end of relative imports

## Add an engine

If it speaks the Agent Client Protocol, add one line to `packages/adapters/src/acp/presets.ts`. Otherwise, write an adapter. [The adapter guide](packages/adapters/README.md) goes through it, and the contract tests tell you when it is complete. You don't need an account, because the tests use a stand-in for the program.

## Add a check suggestion

When somebody adds a project, Crewline looks at its files and suggests checks. The rules are in `packages/server/src/git/suggest.ts`, with tests in `packages/server/test/git.inspect.test.ts`.

To support another tool:

1. Add the file that gives it away to `TELLING`, if its text has to be read.
2. Add a line that suggests the command, with a reason people can read.
3. Add a test.

Never put text from the repository in the command. Nothing runs before a person approves it, but people trust what is suggested.

## Tests

- They use `node:test`. Run one file with `node --test packages/server/test/git.inspect.test.ts`.
- They must pass on a busy computer. Wait for something to happen, not for an amount of time.
- Use port 0, and a temporary folder that you remove afterwards.
- Only stop programs the test started itself.
- Never start a real engine, and never use the network.
- A fix comes with a test that fails without it.

## Style

- Keep code compact and readable. A comment says why, not what.
- Write for people who don't program: plain words, short sentences, no exclamation marks.
- Add a dependency only if there is no good way without one, and say why. Crewline is published without any.

## Work made with agents

That is welcome, and it is what Crewline is for. You are still the author: read it, run it, and be able to explain it. Say in the pull request that an agent helped. [AGENTS.md](AGENTS.md) is for the agent.

## Security

Never report a weakness in an open issue. See [SECURITY.md](SECURITY.md).
