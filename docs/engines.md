# Engines

An engine is the program that runs an agent. Crewline starts the one installed on the computer where Crewline runs, unchanged. To set one up, install it, sign in, and choose "Check again" under Crew.

## Support

| Level | Engines | What it means today |
| --- | --- | --- |
| Supported | Claude, Codex, OpenCode | Each has an adapter that passes the same tests against a stand-in for the real program. Claude has done one small job with a real account. Codex and OpenCode haven't been tried with one yet |
| Experimental | Everything else | It should work through the Agent Client Protocol. Nobody has checked each program |

Crewline warns you when a program is outside the versions in the sections below. If you try an engine for real, please tell us how it went with the "Engine report" form.

## Signing in

There are two ways:

- **The program's own sign-in.** You sign in with the program itself, and Crewline never reads what it stores.
- **An API key.** Save it under Settings, Keys. Claude and Codex then use the key instead of your plan, and the provider bills you for it.

Crewline never asks for a subscription token, and refuses one in the key field. Check your plan's terms before you let agents run on it unattended.

Saved keys are encrypted. Crewline tests a key by asking the service for its list of models.

## Claude

| | |
| --- | --- |
| Install on Windows | `winget install Anthropic.ClaudeCode` |
| Install on macOS and Linux | `curl -fsSL https://claude.ai/install.sh \| bash` |
| Sign in | `claude auth login` |
| Versions | 2.1.302 or newer, before 2.2 |
| Models | The list comes from the program, so new ones appear once you update it. You can also type a full model name |

- You need a paid Claude plan or a Console account.
- Its settings files and the repository's `CLAUDE.md` are not loaded. Agents do read `AGENTS.md`. Put other instructions in the project's settings.
- Costs are the program's own estimate.

[Official setup guide](https://code.claude.com/docs/en/setup)

## Codex

| | |
| --- | --- |
| Install | `npm install -g @openai/codex` |
| Sign in | `codex login`, or `codex login --device-auth` on a server without a browser |
| Versions | 0.170 or newer, before 1.0 |
| Models | The list comes from the program |

- It reports tokens but no cost, so a budget in dollars doesn't hold it back. Use one in tokens.
- The repository's `.codex` folder is ignored. Its `AGENTS.md` and skills are read.

[Official guide](https://learn.chatgpt.com/docs/codex/cli)

## OpenCode

| | |
| --- | --- |
| Install | `npm install -g @opencode/cli` |
| Sign in | `opencode auth login` |
| Versions | 2.x |
| Models | Those of the providers you signed in to, and local ones |

- Settings a repository brings along are not loaded.
- To let it use a key you saved in Crewline, choose the key in the menu beside OpenCode, under Crew.

[Official guide](https://opencode.ai/docs/)

## Local models

A model only answers. OpenCode is the program that reads and edits files with it, so install that first. You don't need to sign in to it.

Then go to Crew, "Add an engine", "A model server", and choose one:

| Server | Usual address | Before you start |
| --- | --- | --- |
| Ollama | `http://localhost:11434/v1` | Get a model that can use tools, and give it enough context |
| LM Studio | `http://localhost:1234/v1` | Load a model with enough context, then run `lms server start` |
| Another address | Any that works like the OpenAI API | Have its key ready, if it needs one |

**Context matters most.** Agents read a lot of code. Crewline warns below 32,000 tokens and advises 64,000. Ollama often starts with less. To raise it, set it in the app, or start the server with:

```
OLLAMA_CONTEXT_LENGTH=64000 ollama serve
```

In PowerShell:

```
$env:OLLAMA_CONTEXT_LENGTH = 64000; ollama serve
```

`ollama ps` shows what a loaded model has.

Models that can't use tools are left out of the list. Small models often lose track of longer tasks, so start with small ones. If Crewline runs in a container, `localhost` means the container, so use the address of the computer with the models.

## Experimental engines

These speak the Agent Client Protocol. Install the program and sign in to it first.

| Engine | Install | Command Crewline runs |
| --- | --- | --- |
| Antigravity | See its own site | `agy acp` |
| Gemini CLI | `npm install -g @google/gemini-cli` | `gemini --acp` |
| GitHub Copilot | `npm install -g @github/copilot` | `copilot --acp --stdio` |
| Qwen Code | `npm install -g @qwen-code/qwen-code` | `qwen --acp` |
| Goose | See its own site | `goose acp` |
| Cursor | See its own site | `cursor-agent acp` |

For another program, go to Crew, "Add an engine", "Another program", and give the command that starts it in this mode, such as `my-agent acp`.

With these engines:

- Crewline can't always stop the program from loading settings a repository brings along.
- Some don't report tokens or cost, so a budget may not hold them back.
- How they ask for permission differs. What Crewline knows an engine can't do is listed beside it, under Crew.

## Write an adapter

See [the adapter guide](../packages/adapters/README.md).
