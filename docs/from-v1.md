# Coming from version 1

Version 2 was written from the beginning, and starts empty. It doesn't read version 1's database, and there is no importer.

## Run both for a while

They don't get in each other's way:

| | Version 1 | Version 2 |
| --- | --- | --- |
| Runs as | Docker containers, or Node | One Node program |
| Port | 3000 | 4747 |
| Data | PostgreSQL, or its own `data` folder | One folder, `.crewline` in your home folder |

1. Finish or stop what version 1 is working on.
2. Merge or push the branches you want to keep.
3. [Install version 2](getting-started.md) and add the same repository.
4. Copy instructions you still need into the project's settings, or into an `AGENTS.md` in the repository.
5. Keep version 1 and its database until you no longer need its history.

Don't let both work on the same task.

## What changed, and why

| Version 1 | Version 2 | Why |
| --- | --- | --- |
| An agent led the work and decided what came next | Plain code does | An agent can lose the thread. Code can't talk itself into anything |
| Agents ran the checks, and judged when work was finished | Crewline runs your checks itself, on the exact commit | Agents too often said "done" when it wasn't |
| Claude | Claude, Codex, OpenCode, local models and others | You choose, and one can check another |
| A subscription token in `.env` | The engine's own sign-in, or an API key | Crewline has no business holding your subscription |
| PostgreSQL | One database file | Less to set up and look after |
| Cards, channels and discussions | Jobs, with one list of what needs you | Less to follow |

## What is not there

Version 2 is smaller on purpose. It has none of these:

- channels, and discussions between agents
- remote agents, which run on other computers
- the Dev-Ops agent, and commands on your other machines
- Crewline's own library of skills, and its browser for agents
- projects that only some people can see: everybody sees every project

If you rely on one of them, stay with version 1 for now, and open an idea that says what you use it for.

Words have changed too: a card is now a job or a task, and the Project Manager is gone. A planner proposes the plan, and you approve it.
