# How this project is looked after

This is a small project, made and maintained by ARAMAI.

- **Who answers for it.** One role, the accountable maintainer at ARAMAI. That role holds the release keys and has the last word on rules, releases and security reports.
- **Who replies first.** Automated agents that ARAMAI runs sort new issues and do the first review of pull requests. They do not run your code on our machines. A pull request that touches the workflows, the built files or the release waits for a person.
- **When.** You get a first answer within two business days.
- **If the maintainer changes.** The role passes to someone else at ARAMAI, with the release keys, and this file stays true. If ARAMAI stops maintaining the project, the README will say so, and the code stays available under its license.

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

## Releases

Pushing a version tag runs [the publish workflow](.github/workflows/publish.yml). It publishes only when the tests pass and the package holds exactly the files in `scripts/package-files.txt`. Every release has a line in [CHANGELOG.md](CHANGELOG.md).

## Security

Report a vulnerability through a private advisory on GitHub, as [SECURITY.md](SECURITY.md) describes. Please do not open a public issue for it.
