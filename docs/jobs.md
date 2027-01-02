# Jobs

A job is one thing you asked for. It has one or more tasks. Each task is built by one agent on its own branch, and merged by itself.

## Ask

Go to Now, or press C. Say what you want and how you would know it works. You can attach files, and choose who builds it and whether you want a plan.

## Plan

A planner reads the code and proposes one to seven tasks. Each task says what must be true at the end, and what will show it: a check, a test the agent writes, or you looking at it.

A plan with one task that isn't high risk starts by itself. Others wait for you. You can change the tasks, what shows that they work, their risk and what they wait for, or choose "Ask for changes" and say what should be different.

Without a planner, your request becomes one task that only you can judge.

## While it is built

Each agent has its own copy of the project. Its steps are under Work, and you can write to it under Talk. What you write there never approves or merges anything.

Your words reach every agent that needs them, once. What you say during planning is read by the planner and by everybody who builds afterwards.

| When you write | What happens |
| --- | --- |
| An agent is working | It gets your words at once, or with its next step |
| The work is being checked or reviewed | It goes back to the agent with your words |
| The work waits for your yes | It stays as it is. To change it, choose "Ask for changes" |
| The only open task is stopped, or has a question | Your words are the answer, and it goes on |
| Several tasks are open | Each of them gets your words. A task that is stopped or has a question stays that way |

A plain "thanks" changes nothing, and "go on" only starts what was stopped.

What needs you is asked in the project's chat and listed under Needs you: a plan, a question, a permission, a merge or a problem.

### Permissions

Agents may work freely in their own folder. For some things they have to ask, such as files outside it, installing something for the whole computer, or sending data away. They also ask for anything Crewline has no rule for. You can allow it once, allow it for this task, or refuse.

Some things are always refused, such as `git push`, publishing a package and `sudo`. These rules prevent accidents. They won't stop a program that means harm. See [Security](security.md).

## Proof

When an agent hands in work, Crewline freezes that commit and runs your approved checks in a clean copy of it. What the agent ran itself doesn't count. A new commit starts again with no proof.

- A check that fails is run once more. If it then passes, you see that it took two tries.
- A check that also fails without the change is not blamed on the agent.
- After a real failure, the agent gets the output and repairs its work.

For each thing you asked for, you see one of these:

| | |
| --- | --- |
| **Shown** | An approved check passed on this exact version. Where a test should show it, that is a test the work adds, and it fails without the change |
| **Not shown** | Nothing that ran shows it, and it says what is missing. If the reviewer has an opinion, it is beside it, as an opinion |

To find out whether a new test shows anything, Crewline runs it once more on the code as it was, with only the new and changed test files added. A test that passes there shows nothing. After a failure there, the same check has to pass on the whole work once more. Sometimes nobody can tell, for example when that check failed before the change too. Then a person decides. Which files are tests is a setting of the project.

Some of what is shown is too little for work to merge with nobody looking, and it says so:

- the new test can't even start without the change, for example because it uses a file that isn't there yet
- a check passed only on the second try
- new tests are meant to show more than one thing, so Crewline can't tell which of them failed

Such work needs a review, or you.

"Shown" is as good as your checks. A test can fail without the change and still miss something, so look at the tests for anything that matters.

## Review

A second agent reads the change and looks for defects. It can't approve or refuse. Work goes back to the builder when something you asked for isn't met, when there is a risk for security or data, or when the reviewer names one of your checks that fails. Crewline runs that check itself, and it only counts if it really fails. Everything else is advice.

A reviewer can name an approved check, with one test file after it if that helps. Crewline runs no other command for it. It shows you what the reviewer says instead, and the work doesn't merge by itself.

Every change is reviewed, if your crew has somebody other than the builder who can do it. Without a reviewer, small work can still merge by itself when Crewline saw a check fail without the change and pass with it, for each thing you asked for. What counts as too little is under [Proof](#proof).

## When it gets stuck

Every retry is counted. For one task these are the limits:

| What | At most |
| --- | --- |
| New attempts | 2 |
| Repairs after failed checks or findings | 3 |
| Reviews | 2 |
| Times sent back from merging | 2 |
| Times the engine itself fails | 3 |

An agent that goes round in circles is stopped too. Crewline notices when a command keeps giving the same result, also when only the times and numbers in it differ, and when the files keep going back to what they were.

There is no limit on how long an agent may work. After 30 minutes with nothing new to show for it, Crewline asks it how it is getting on. After 30 more it is stopped, and the next attempt starts fresh.

A step that is under way three times in a row when Crewline itself stops isn't started again by itself. A plan becomes one task, a review is left to you, and work waits for you.

After that it waits for you, with what was tried. You can let it try again, give a hint, or leave the task out.

## Merge

Merges happen one at a time in each project. Crewline combines the work with the latest version of your branch, and runs the required checks on the result. It moves the branch only if nobody else has moved it meanwhile.

- **A folder on your computer.** The branch in your folder moves. If your own unsaved changes are in the way, nothing happens and you are told. That includes changes you told Git to ignore with `assume-unchanged` or `skip-worktree`. While you or another program uses Git there, Crewline waits a moment and tries again.
- **A repository at an address.** Crewline pushes the merge.
- **Pull requests.** With GitHub, Crewline can open a pull request instead, and waits for somebody to merge it there. Choose this in the project's settings.

If your main branch itself fails its checks, merging stops for the project. You can have it fixed, undo the last merge, or say that it works again.

## Check with me on

This project setting decides what merges by itself.

| Choice | What it means |
| --- | --- |
| Everything | You approve every merge. Good for the first week |
| Important things | Small, low-risk work that is shown to work merges by itself. Small means at most 60 changed lines. This is the default |
| Only problems | Work merges by itself when the checks and the review pass and nothing stands out |

Without a review, work merges by itself only if Crewline saw a check fail without the change and pass with it.

These always wait for you:

- plans with more than one task
- work marked as high risk
- changes to existing tests, and to what they compare with, such as snapshots
- changes to anything that checks or CI may use: files that start with a dot, settings of tools, package scripts, lock files, and files that an approved check names
- very large changes, also when they are only a few very long lines, and binary files
- another version of a submodule
- work where the reviewer says that something you asked for isn't met
- changes to the paths you protect
- new dependencies, unless you turn that off
- work that isn't shown to do what you asked
- everything, while the project has no approved check that is required

The settings page shows what your choice would mean for some everyday work.

## Undo

Choose Undo on a merged job, or under History. Crewline makes a new commit that takes the change back out, and checks it like any other work. What was merged after it stays. If later work changed the same lines, an agent takes it out instead, and you look at the result first. Nothing is removed from your repository's history.

## Budgets

A job can have a limit in dollars or tokens, and the whole crew can have one for each day, under Settings. Dollars only count what an engine reports, and not every engine does.

## What is kept

Jobs, decisions and results stay. The steps of each agent are kept for 30 days, which an admin can change under Settings, and the branch of a task for 14 days after it ends. Work folders go after one day.
