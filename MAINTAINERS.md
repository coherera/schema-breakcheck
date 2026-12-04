# How this project is looked after

This is a small project. The maintainers read every issue and pull request, and do not promise a response time.

## A wrong verdict

This is the most useful thing you can report. The two versions of the schema are enough, cut down as far as you can, with the line the tool printed. A change called `safe` that rejects data or takes something away from readers comes before everything else.

## Issues and pull requests

- A fix comes with a test that fails without it.
- A new rule, or a change to one, starts as an issue with a real example. The maintainers decide, and say why.
- An idea that does not fit what the tool is for is closed with a reason. That is not a judgement of the idea.
- [CONTRIBUTING.md](CONTRIBUTING.md) has the commands and the sign-off.

## Rules and versions

People fail their builds on rule IDs, so [docs/RULES.md](docs/RULES.md) is treated as an interface.

- Changing what a rule means, or its class, is a major version.
- A new rule for something that was `unknown` is a minor version.
- Making the code do what RULES.md already says is a patch.
- A rule ID is never reused, also after the rule is gone.

## Security

Report a vulnerability through a private advisory on GitHub, as [SECURITY.md](SECURITY.md) describes. Please do not open a public issue for it.
