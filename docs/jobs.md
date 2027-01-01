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

Jobs that need you are at the top of Now: a plan, a question, a permission, a merge or a problem.

### Permissions

Agents may work freely in their own folder. For some things they have to ask, such as files outside it, installing something for the whole computer, or sending data away. You can allow it once, allow it for this task, or refuse.

Some things are always refused, such as `git push`, publishing a package and `sudo`. These rules prevent accidents. They won't stop a program that means harm. See [Security](security.md).

## Proof

When an agent hands in work, Crewline freezes that commit and runs your approved checks in a clean copy of it. What the agent ran itself doesn't count. A new commit starts again with no proof.

- A check that fails is run once more. If it then passes, you see that it took two tries.
- A check that also fails without the change is not blamed on the agent.
- After a real failure, the agent gets the output and repairs its work.

For each thing you asked for, you see one of these:

| | |
| --- | --- |
| **Shown** | An approved check passed on this exact version. If a test should show it, the work must also add or change a test |
| **Not shown** | Nothing that ran shows it. If the reviewer has an opinion, it is beside it, as an opinion |

"Shown" is as good as your checks. A poor test can pass too, so look at the tests for anything that matters.

## Review

A second agent reads the change and looks for defects. It can't approve or refuse. Work goes back to the builder when something you asked for isn't met, when there is a risk for security or data, or when the reviewer names a command that fails. Crewline runs that command itself, and it only counts if it really fails. Everything else is advice.

Small, low-risk work that is fully shown to work skips the review.

## When it gets stuck

Every retry is counted. For one task these are the limits:

| What | At most |
| --- | --- |
| New attempts | 2 |
| Repairs after failed checks or findings | 3 |
| Reviews | 2 |
| Times sent back from merging | 2 |
| Times the engine itself fails | 3 |

After that it waits for you, with what was tried. You can let it try again, give a hint, or leave the task out.

## Merge

Merges happen one at a time in each project. Crewline combines the work with the latest version of your branch, and runs the required checks on the result. It moves the branch only if nobody else has moved it meanwhile.

- **A folder on your computer.** The branch in your folder moves. If your own unsaved changes are in the way, nothing happens and you are told.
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

These always wait for you:

- plans with more than one task
- work marked as high risk
- changes to existing tests, or to how checks run
- very large changes, and binary files
- changes to the paths you protect
- new dependencies, unless you turn that off
- work that isn't shown to do what you asked
- everything, while the project has no approved check that is required

The settings page shows what your choice would mean for some everyday work.

## Undo

Choose Undo on a merged job, or under History. Crewline makes a new commit that takes the change back out, and checks it like any other work. Nothing is removed from your repository's history.

## Budgets

A job can have a limit in dollars or tokens, and the whole crew can have one for each day, under Settings. Dollars only count what an engine reports, and not every engine does.

## What is kept

Jobs, decisions and results stay. The steps of each agent are kept for 30 days, and the branch of a task for 14 days after it ends. Work folders go after one day.
