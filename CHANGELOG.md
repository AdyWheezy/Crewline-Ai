# Changes

What changed for people who use Crewline. Version numbers follow [Semantic Versioning](https://semver.org). Until 2.0.0 is out, anything can still change.

## 2.0.0-alpha.0 (not released yet)

Crewline was written again from the beginning. It starts empty, beside version 1. See [Coming from version 1](docs/from-v1.md).

### New

- Ask for something, and get a plan of up to seven tasks that you can change before it starts.
- Crewline runs your checks itself, on the exact commit, and shows for each thing you asked for whether it is shown to work.
- A second agent reviews the work. Crewline runs the checks it says are failing.
- Merges happen one at a time, and are checked again with the latest version of your branch. Each can be undone.
- You choose what merges by itself: nothing, small and low-risk work, or everything without problems.
- Every retry is counted. After the last one, a person decides.
- Claude, Codex and OpenCode as engines, local models through OpenCode, and experimental support for programs that speak the Agent Client Protocol.
- A demo that needs no account.
- Team mode, with roles and invite links.
- `crewline doctor` and `crewline backup`.
- Updates from GitHub, under Settings, About or with `crewline update`. If a new version doesn't start, Crewline goes back to the one before it.
- `sh deploy.sh` puts Crewline on a server with Docker and HTTPS, and keeps it up to date.
- One Node program with its data in one folder. No database server.

### Known limits

- Claude has done one small job with a real account. Codex and OpenCode have only been tested against stand-ins.
- It has only been used on Windows 11. On Linux it has run in automatic tests.
- It is not on npm, and `deploy.sh` has run on Linux only in automatic tests, without HTTPS.
- Nothing can be brought over from version 1.
