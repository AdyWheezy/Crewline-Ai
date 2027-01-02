# Troubleshooting

Start with this. It checks Node, Git, the data folder and your engines, and says what to do:

```
crewline doctor
```

Without the installed command, write `npm start -- doctor` in Crewline's folder.

## Starting

**It says the port is in use.** Something else uses the one you chose. Give another with `--port`, or leave the flag out and Crewline finds a free one. With `--origin` it doesn't look for another, because your proxy leads to this one.

**It says Crewline is already running.** That is the address of the one that runs, with a new sign-in link. To run a second one, give it its own `--data` folder.

**The page is missing after an update from source.** Run `npm ci` and `npm run build` again, then restart. An update from Settings, About does both for you.

**An update didn't start, and Crewline went back.** Nothing was lost. What the new version said is in the terminal, or in the log of the service. Settings, About says so too, and you can try again when something newer is there. See [Updating](deploy.md#update).

**It says the data was written by a newer version.** Update Crewline, or restore a backup from before the update.

## Signing in

**The link doesn't work any more.** Each link works once, for a short time. Get another with `crewline link`. With your own data folder, add the same `--data`. For the demo, add `--demo`. Where Crewline runs, it printed the whole command when it started.

**I have to sign in again.** Your browser keeps a sign-in for one exact address. `localhost` and `127.0.0.1` are two, and so are two ports. Open the one Crewline printed, or use a new link.

**"This address isn't one Crewline knows."** You opened it by a name it wasn't told about. Start it with `--origin` and the exact address in your browser, with `https://` and any port.

**The page opens behind a proxy, but nothing updates.** The proxy has to pass on WebSocket connections and the `Host` header. Compare yours with [the examples](team.md#start-it).

## Engines

**An engine is installed, but not found.** Crewline looks where your terminal looked when it started. Open a new terminal, check that the program runs there, and start Crewline again from it.

**An engine is signed out.** Sign in with the command that is shown, under the same account that runs Crewline. Then choose "Check again" under Crew. An API key in your environment doesn't count, so save it under Settings, Keys.

**The version has not been tested.** Crewline says so when a program is newer or older than it knows. It may still work.

**A local model answers badly or stops early.** It probably has too little context. See [Local models](engines.md#local-models).

## Jobs

**A job waits and no agent starts.** Look under Crew. Either no engine is ready, all agents are busy, an engine reached its limit, or the daily budget is used up. The chat and Crew show what is in the way.

**A check passes for me, but not in Crewline.** It runs in a clean copy of the commit, so files that aren't committed are missing. That includes `node_modules`, built files and `.env`. Put what the project needs in the setup command. Commands run with `sh`, and on Windows with the one that comes with Git, if it is there.

**Nothing merges by itself.** Every merge waits while no required check is approved. Otherwise, the job says why it waits. [Check with me on](jobs.md#check-with-me-on) has the rules.

**It says my changes are in the way.** You have unsaved changes in files the merge would touch. Commit them or put them aside, then try again.

**It says my folder is in use.** Another program is using Git there, or stopped halfway and left a lock. The message names the file. Close editors and terminals that are busy with Git in that folder. If none are, delete the file and try again. Locks that Crewline left itself, after a crash or a power cut, it removes by itself.

**It can't push.** For GitHub, the token needs to read and write Contents, and Pull requests if you use those. Rules that protect the branch can also refuse a push. Use pull requests for such a project.

**Merging has stopped for the whole project.** The main branch fails its own checks. Open the project's settings to start a fix, undo the last merge, or say that it works again.

## Still stuck

Open an issue with the "Something is wrong" form, and add what `crewline doctor` prints. Look through it first: it can name folders on your computer.
