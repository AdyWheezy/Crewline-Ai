# Notes for AI assistants

## Helping someone set up Crewline

If the person wants to install, deploy, self-host, update, back up or troubleshoot Crewline, follow [`skills/crewline-setup/SKILL.md`](skills/crewline-setup/SKILL.md). Go one step at a time, never ask them to paste tokens or passwords into the chat, and never print `.env`.

## Working on Crewline's code

- Node 24+ runs the TypeScript in `server/` directly; there is no build step. The web app in `public/` is plain HTML, CSS and JavaScript.
- `npm test` runs the end-to-end tests (simulated agents, real git, in-memory database). `npm run typecheck` runs `tsc --noEmit`. Both should pass before a change is done.
- Database changes go at the end of the `MIGRATIONS` array in `server/db.ts`; never edit an existing migration.
- Crewline is for a single owner. Permission checks live in `server/rbac.ts` and are enforced on the server for every request.
- The README is written for people setting it up: keep it in plain, everyday English when you change behaviour it describes.
