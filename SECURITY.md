# Security policy

## Report a weakness

Please report it in private, not in an open issue or pull request:

1. Open the Security tab of this project's page.
2. Choose "Report a vulnerability".
3. Say what somebody could do with it, and how to reproduce it. A small example helps most.

Only the maintainers can see your report. We will answer there, tell you what we find, and agree with you on when to make it public. This is a small project, so we can't promise a time. We can't pay for reports, but we will name you in the notes if you like.

If an agent helped you find it, check that it really works before you send it.

## Which versions get fixes

| Version | Fixes |
| --- | --- |
| 2.0, alpha | Yes, in the newest version |
| 1 | No |

## What counts

[Security](docs/security.md) says what Crewline protects and what it doesn't. Reports about the first are the most useful, for example:

- an agent that approves or merges, or changes a result
- a web page, or somebody without the right role, that can do something in Crewline
- a saved key that ends up where it shouldn't

With the default setting, agents run as you and can reach what you can reach. That is known, and described there.

A weakness in an engine belongs with the people who make it.
