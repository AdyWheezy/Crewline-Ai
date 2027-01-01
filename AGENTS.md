# For coding agents

Crewline runs coding agents on people's repositories. Read [ARCHITECTURE.md](ARCHITECTURE.md) before you change how work moves, and [CONTRIBUTING.md](CONTRIBUTING.md) for the rules that apply to everybody.

## Commands

| | |
| --- | --- |
| Install | `npm ci` |
| Types | `npm run typecheck` |
| Lint | `npm run lint` |
| All tests | `npm test` |
| One test file | `node --test packages/server/test/git.inspect.test.ts` |
| Build | `npm run build` |
| Everything above | `npm run check` |
| In a browser | `npm run e2e`, after a build |

To try something by hand, use your own data folder and don't open a browser:

```
node packages/server/src/main.ts demo --no-open --port 0 --data <a temporary folder>
```

## Rules that must stay true

1. Code moves work, and models only do work. What an agent writes never changes a task's state by itself. The moves are in `packages/protocol/src/machine.ts`.
2. Proof belongs to one exact commit. Only a result Crewline produced itself can say "shown". See `packages/protocol/src/proof.ts`.
3. Every loop has a limit, and ends with a decision for a person.
4. Changes to data go through `store.commit`, together with the event that explains them.
5. Only `packages/server/src/git` runs Git or holds a Git credential.
6. Agents never get the server's environment, a Git credential, or a way to approve or merge.
7. A command from a repository never runs before a person has approved it.

## Code

- Node runs the TypeScript as it is. Use only syntax that can be removed, `import type` for types, and `.ts` in relative imports.
- It has to work on Windows, Linux and macOS. Build paths with `node:path`, and give arguments as a list, never through a shell.
- Packages import only what ARCHITECTURE.md allows. Lint checks it.
- Keep it compact. A comment says why, not what.
- Don't add a dependency without asking.

## Words people see

Plain English, short, sentence case. No jargon, no exclamation marks, no emoji. Say what happened and what to do next.

## Don't

- Start a real engine with a prompt. It spends somebody's account. The demo and the stand-ins in `packages/adapters/test/fakes` are there for this.
- Read `.env` files or saved keys.
- Weaken or skip a test to make it pass.
- Stop programs you didn't start.
- Push, publish or release.

## Before you say it is done

Run `npm run check`, and try the change in the running program if people can see it. Say what you ran, and what you didn't.
