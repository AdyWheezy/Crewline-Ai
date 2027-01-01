# How Crewline works

Crewline runs coding agents from any vendor on your own repositories. You ask for something; it is planned, built on a branch,
proved by checks Crewline runs itself, reviewed by a second agent, and merged when you say so.

One Node process, one SQLite file, one WebSocket. No database server, no account, no telemetry.

## The idea in five rules

1. **Code moves work. Models only do work.** What runs next, whether checks passed, and whether something may merge are decided by plain
   code (`packages/protocol/src/machine.ts`). Nothing a model writes can change a task's state.
2. **One task, one writer, one branch.** A job is split only when its parts can each be merged alone. At most seven tasks, one level deep.
3. **Proof belongs to an exact commit.** Checks, reviews and approvals name a candidate. A new commit starts with no proof.
4. **Every loop is counted.** Automatic retries end in a decision for a person. Nothing goes round in circles.
5. **An agent's word is not evidence.** "Shown" appears only when Crewline ran something that shows it. A new test also runs on the code as it was, and has to fail there. Work that merges with nobody asked needs that, or a review.

## Words

| Word | Means |
|---|---|
| **Job** | One thing you asked for. Has a plan, tasks, talk and a result |
| **Task** | One piece of a job: one agent, one branch, one merge |
| **Crew** | Your agents. Each has a role (builder, reviewer, planner), an engine and a model |
| **Engine** | The program that runs an agent: Claude, Codex, OpenCode, or anything that speaks the Agent Client Protocol |
| **Check** | A command you approved, such as `npm test`. Crewline runs it in a clean checkout |
| **Candidate** | A frozen piece of work, ready to be proved |
| **Needs you** | The one inbox: plans, questions, permissions, merges and problems |

## A task's life

`draft → ready → building → proving → reviewing → approving → landing → done`

A task can also be **held** in place (question, permission, budget, limit, stuck, dispute, environment, paused). Each hold that needs a person
has exactly one open decision. The transition table is a pure function with a test that visits every reachable state.

Merging is a queue of one per project: combine with the latest default branch, run the required checks on that exact tree, then push only
if the branch is still where it was.

In a person's own folder that means holding Git's locks for a moment. What is about to be locked is written down first, outside that folder
(`git/cutOff.ts`). After a crash, at the next start and before the next merge, Crewline removes the locks it can show are its own and puts
half-written files back. It never removes anybody else's.

## Packages

| Package | Holds | May import |
|---|---|---|
| `protocol` | Types, state machine, proof rules, commands, events and the reducer. No input or output | nothing |
| `adapters` | One folder per engine, a scripted demo engine, and the contract tests every adapter passes | `protocol` |
| `server` | Store, git, checks, supervisor, HTTP, live updates, sign-in | `protocol`, `adapters` |
| `web` | The interface | `protocol` (types and pure functions, never `commands` values) |
| `crewline` | The published package: a small launcher, the bundled server and the built interface | built output only |

### Server

| Folder | Job |
|---|---|
| `store/` | SQLite. `commit()` writes rows and the event that explains them in one transaction |
| `git/` | The only place that runs git or holds a git credential |
| `checks/` | Runs approved commands in clean checkouts |
| `engine/` | The supervisor: scheduling, runs, briefs, reviews, landing, recovery, budgets |
| `commands/` | One handler for each entry in `protocol/src/commands.ts` |
| `http/`, `live/`, `auth/` | The outside: requests, the socket, sign-in, secrets |
| `cli/` | The command line, the demo's set-up, and the lock that keeps two servers out of one folder |

`ports.ts` lists the interfaces between them.

## Data

A change is `store.commit({ type, text }, (w) => w.set('task', task, patch))`. The event carries the changed rows, so the browser needs no logic
of its own: it loads a snapshot, then puts rows in place as events arrive, and after a break asks for everything since its last number.
What agents print is high volume, so it goes in its own table and is streamed only to people looking at that run.

## Safety

See [the threat model](docs/security.md). In short: a worktree keeps agents out of each other's way but does not protect your computer;
approval prompts are guard rails, not walls. Agents never hold git credentials, never see the server's environment, and can't approve or merge.
