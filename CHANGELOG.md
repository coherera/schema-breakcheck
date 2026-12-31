# Changelog

A change to what a rule means, or to its class, is a major version. [MAINTAINERS.md](MAINTAINERS.md) says what the other numbers mean.

## 0.1.0

Not released yet. The first release will hold this:

- `schema-breakcheck check` compares the JSON Schema files and dbt property YAML of two git revisions. `schema-breakcheck diff` compares two JSON Schema files.
- Each change is `breaking`, `warning`, `safe` or `unknown`, under a rule in [docs/RULES.md](docs/RULES.md). A change is `safe` only with a proof, which the JSON output names.
- A GitHub Action does the same on a pull request, and keeps one comment up to date.
- Output as text, JSON or Markdown, and a small library.
