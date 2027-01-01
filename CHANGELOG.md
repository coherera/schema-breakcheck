# Changelog

A change to what a rule means, or to its class, is a major version. [MAINTAINERS.md](MAINTAINERS.md) says what the other numbers mean.

## 0.2.0 (not released)

- Content models are checked: Strapi schema files, WordPress ACF JSON and Drupal configuration exports, under new rules CM001 to CM902 in [docs/RULES.md](docs/RULES.md#content-models). A repository with such files, where 0.1.0 had no answer for them, may now fail a pull request.
- Drupal's own type files, `config/schema/*.schema.yml`, are not JSON Schema and are left out. `--schemas` brings them back.
- The proofs `new name` and `documentation` cover content models too. No JSON Schema or dbt rule changed.
- The library has `diffContent`.
- JSON Schema files written in YAML are checked: `*.schema.yaml`, `*.schema.yml` and YAML files that `--schemas` matches. They get the same rules, classes and exit codes as their JSON twin. 0.1.0 passed over them.
- New rule JS904: `unknown` for YAML with something that JSON cannot hold, or that YAML readers take in different ways. This holds for a YAML file that a `$ref` leads to as well, so a repository that had an answer there may now get `unknown`.

## 0.1.0

The first release.

- `schema-breakcheck check` compares the JSON Schema files and dbt property YAML of two git revisions. `schema-breakcheck diff` compares two JSON Schema files.
- Each change is `breaking`, `warning`, `safe` or `unknown`, under a rule in [docs/RULES.md](docs/RULES.md). A change is `safe` only with a proof, which the JSON output names.
- A GitHub Action does the same on a pull request, and keeps one comment up to date.
- Output as text, JSON or Markdown, and a small library.
