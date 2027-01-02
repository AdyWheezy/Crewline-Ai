# Getting started

## What you need

- [Node](https://nodejs.org) 24.15 or newer
- [Git](https://git-scm.com) 2.45 or newer
- For real work, at least one [engine](engines.md)

Crewline has been run on Windows 11. It is written to work on Linux and macOS too, but nobody has tried that yet.

## Install

Crewline is not on npm yet. The package called `crewline` there is another project, so don't install that one. Copy the address of this repository, then:

```
git clone --branch v2 <the address of this repository> crewline
cd crewline
npm ci
npm run build
```

`--branch v2` is needed until version 2 is on the main branch. `npm run demo` starts the demo, and `npm start` starts Crewline.

To get a `crewline` command that works in any folder, run this in the same place:

```
npm install --global ./packages/crewline
```

The command uses the files in this folder, so keep the folder. The rest of these pages write `crewline`. Without the command, write `npm start --` instead, in the same folder:

```
npm start -- doctor
npm start -- --port 5000
```

## Try the demo

```
crewline demo
```

The demo has its own sample project, its own data folder and four agents that follow a script. No AI is used, and nothing leaves your computer. To begin again, stop it and run `crewline demo --reset`.

"Add due dates to tasks and fix the failing test" shows the most: a plan with three tasks, a merge that needs nobody, a question, a mistake that a review finds, and two merges you decide on.

## Start Crewline

```
crewline
```

It prints an address and a sign-in link, and opens your browser. The link works once, for 15 minutes. `crewline link` makes a new one. On your own computer there is no password.

### 1. Get an engine ready

Crewline looks for the programs you have. Each is ready, signed out or not installed, with the command that fixes it. Run the command in a terminal, then choose "Check again".

Once one is ready, Crewline makes a first crew: a builder, a reviewer and a planner. If a second engine is ready, the reviewer uses that one. You can change all of this under Crew.

### 2. Add your project

Choose a folder on the computer where Crewline runs, or give the address of a repository. The repository needs at least one commit.

- **A folder.** Agents never work in it. They work in copies, and Crewline moves the branch in your folder when something merges. It won't do that if your own unsaved changes are in the way.
- **An address.** Crewline keeps its own copy and pushes finished work. A private repository on GitHub needs a token, under Settings, Keys.

### 3. Approve the checks

A check is a command that passes when it ends without an error, such as `npm test`. Crewline suggests some from the files in your project. Nothing runs before you approve it, because a command from a repository can do anything.

Also look at the setup command, such as `npm ci`. It runs in each clean copy before the checks.

Checks are what makes the rest work. Without one that is approved and required, every merge waits for you.

### 4. Ask for something small

Say what you want and how you would know it works. Start with something you could judge in a minute, such as a missing test or a wrong message.

[Jobs](jobs.md) explains what happens next.

## Stop it

Press Ctrl+C in the terminal. Agents get a moment to stop, and their work is saved. Crewline carries on when you start it again. Press Ctrl+C twice to stop at once.

## Update it

Crewline looks once a day whether there is a newer version on GitHub, and says so in the sidebar. Go to Settings, About, and choose "Update". It saves your data first, and goes back by itself if the new version doesn't start.

[Updating](deploy.md#update) explains it, and how to do it from a terminal. To run Crewline on a server, see [Deploying](deploy.md).
