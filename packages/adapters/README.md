# Engine adapters

An adapter lets Crewline work with one AI engine. It starts the program the person already has, unchanged, talks to it in the engine's own
language, and turns what it says into Crewline's events. It decides nothing itself: who may do what is up to the server.

| Folder | What it is |
| --- | --- |
| `src/claude` | Claude Code, through its streaming JSON mode |
| `src/codex` | Codex, through `codex app-server` |
| `src/acp` | Any engine that speaks the Agent Client Protocol |
| `src/demo` | The built-in demo, which needs no account |
| `src/shared` | What they have in common |

`createProviders` in `src/index.ts` returns them all.

## Do you need a new adapter?

If the engine speaks the Agent Client Protocol, no: add its command in Settings, or add a preset in `src/acp`. Write an adapter only when the
engine has a documented interface of its own that does more, such as asking for permission or reporting tokens.

Use only documented interfaces, and only the program the person installed and signed in to. Never read an engine's stored sign-in.

## Write one

1. Make `src/<engine>/index.ts` with a function that returns an `AgentProvider` (see `packages/protocol/src/agent.ts`).
   - `probe` finds the program and says which version it is, whether somebody is signed in, and what to do if not. It never sends a prompt.
   - `open` starts the program with `spec.launch` and gives back a session.
2. If the program stays open between prompts, extend `WireSession`. It handles one turn at a time, stopping, crashes and leftover tools.
   You write `begin` (send the prompt) and `interrupt` (ask it to stop), and turn its messages into calls to `emit`, `startTool`, `endTool`,
   `decide` and `finish`.
3. Write a fake in `test/fakes`: a small Node script that speaks the engine's real wire format. `test/shared-fake.ts` has the common parts.
   Use the vendor's published schema, and say in the file where the message shapes come from.
4. Run the contract tests against it. `test/contract.ts` lists the scenarios a fake has to play.

   ```ts
   contract({ label: 'My engine', provider: createMyProvider({ program: { file: process.execPath, args: [fake] }, stopMs: 400 }), sawMcp, sawReadOnly, sawInstructions });
   ```
5. Add the provider to `createProviders`.

Run the tests with `node --test "packages/adapters/test/*.test.ts"`. None of them starts a real engine.

## What every adapter promises

- **A turn ends once.** The last event is always `turn.completed`, and every tool that started has also ended.
- **`open` fails only when the engine can't be started**, with an `EngineError`. Anything else is a failed turn with a code and a sentence a
  person can read.
- **A lost conversation** gives a notice with the code `session-gone`, then a failed turn, so the server can start a new one.
- **Stopping works.** Ask politely, wait a little, then end the program and everything it started.
- **The environment is `spec.env`**, plus settings the engine reads from there. Nothing of the server's own is added.
- **No secrets on a command line.** Every user of the computer can read those. Use the engine's pipe, or its environment.
- **Only Crewline's own tools look like Crewline's.** Name tool servers with `mcpTitle`. The name decides what runs without asking, and a
  repository can bring a server called `crewline_x`.
- **No shell.** `findProgram` finds the program, npm's Windows wrappers included, and arguments stay a list.
- **Messages hold no secrets.** `failed` shortens the engine's own error text but does not clean it, so never add tokens or environment values
  to it yourself.
- **Capabilities are honest.** If the engine only partly does something, say so.
- **Unknown messages are skipped**, and so is a line that can't be read. Engines add things all the time.

### Counting tokens

`input` never includes tokens read from or written to a cache. Some engines include them in their input figure, others don't, so tell `tokens`
which it is: `'inside'` or `'apart'`. Choose the `scope` with care:

| Scope | Means |
| --- | --- |
| `call` | added since the last reading |
| `turn` | the whole turn, once |
| `cumulative` | the session's total so far for this model, replacing the last reading |

## Good to know

**Claude** asks for permission through a small MCP server that Crewline opens on this computer, protected by a token for each session. This is
the documented way (`--permission-prompt-tool`). The settings for the MCP servers are on the program's command line, but the tokens in them are
only named there (`${CREWLINE_MCP_1}`), and Claude Code fills them in from its environment. The agent's instructions are still visible to
anybody who can list processes. Its settings files are not loaded, and neither is a repository's `CLAUDE.md`: the server passes on what matters
as instructions. The list of models comes from the program, through the request its SDK starts with. If that fails, the names that always mean
the newest model are used.

**Codex** is told that the folder is not trusted, so a repository's `.codex` folder is ignored. Its `AGENTS.md` and skills are still read. When
something is refused, Codex only takes a no, so the reason follows as a message. A key from Crewline is handed over when it signs in, and kept
in memory, so it neither replaces the person's own sign-in nor shows up in the environment of the commands the agent runs.

**OpenCode** gets `OPENCODE_DISABLE_PROJECT_CONFIG`, so nothing a repository brings along is loaded, its `AGENTS.md` included. The brief tells
agents to read that. Other engines of the Agent Client Protocol have no such switch that Crewline knows of.
