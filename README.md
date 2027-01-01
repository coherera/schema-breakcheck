# schema-breakcheck

A pull request changes two lines of a schema. What does it break?

**schema-breakcheck** compares JSON Schema files (JSON or YAML), dbt model YAML and [content models](#content-models) between two git revisions, and calls each change `breaking`, `warning`, `safe` or `unknown`. It runs as a command line tool or as a GitHub Action. It runs on its own: no account, no key, no telemetry, and no other tool of ours.

It calls a change `safe` only when it has a proof. When it cannot decide, it says `unknown` and does not guess.

**Whose side it takes.** A change to a JSON Schema is `breaking` when data that was valid is now rejected, or when a property that readers may use is gone. When it starts to allow another enum value, another type or a property that is missing, the senders are fine and a reader may not be: that is a `warning`, and `--strict` fails on it.

<!-- demo:start (written by scripts/make-demo.sh, do not edit) -->

**Without it**, the reviewer sees two changed lines:

```console
$ git diff --unified=0 main
diff --git a/models/orders.yml b/models/orders.yml
--- a/models/orders.yml
+++ b/models/orders.yml
@@ -10 +10 @@ models:
-        data_type: timestamp
+        data_type: date
diff --git a/schemas/common.json b/schemas/common.json
--- a/schemas/common.json
+++ b/schemas/common.json
@@ -3 +3 @@
-    "currency": { "enum": ["EUR", "GBP", "USD"] }
+    "currency": { "enum": ["EUR", "USD"] }
```

**With it**, the reviewer sees what breaks. Nobody edited the invoice and refund schemas; they take the currency from `common.json` through a `$ref`:

```console
$ schema-breakcheck check --base main
breaking DBT005 models/orders.yml /models/orders/columns/placed_at/data_type
         data_type of column "placed_at" in model "orders" went from "timestamp" to "date"; the contract was enforced.
breaking JS007  schemas/invoice.schema.json /properties/currency/enum
         enum no longer allows "GBP".
breaking JS007  schemas/refund.schema.json /properties/currency/enum
         enum no longer allows "GBP".

Breaking changes found: 3 breaking, 0 unknown, 0 warning, 0 safe.
checked 4 of 4 files
$ echo $?
1
```

<!-- demo:end -->

## Try it

Needs Node 20 or newer, and git. In a repository with JSON Schema files, a dbt project or content models:

```sh
npx schema-breakcheck check
```

That compares your working tree with the merge base of `origin/HEAD`, `origin/main` or `origin/master`, the first that exists. To name the revisions, or to compare two files without git:

```sh
npx schema-breakcheck check --base v1.4.0 --head HEAD --strict   # fail on warnings too
npx schema-breakcheck diff old.json new.json --format json     # .yaml files too
```

| Exit code | Meaning |
|---|---|
| 0 | nothing breaking (also when no files were found, which the output says) |
| 1 | something is breaking, or there is a warning and `--strict` is on |
| 2 | something is unknown and nothing is breaking |
| 3 | usage or git error |

To run it before every commit, see [docs/pre-commit.md](docs/pre-commit.md).

## On every pull request

```yaml
name: Schema check
on: pull_request

permissions:
  contents: read
  pull-requests: write # only for the comment

concurrency:
  group: schema-check-${{ github.ref }}
  cancel-in-progress: true

jobs:
  schema-breakcheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0 # the base commit has to be there
      - uses: coherera/schema-breakcheck@v0.2.0
```

The job fails when something is breaking. **`unknown` does not fail the job:** it passes with a warning annotation, and the comment says what could not be judged. The command line tool exits with 2 there. Set `strict: true` to fail on warnings and on `unknown`.

## What the answers mean

The JSON output names the proof behind every `safe`. One convention is part of this: adding an optional property to an open object is `safe`, although data that already had an undeclared property with that name could now be rejected. [docs/RULES.md](docs/RULES.md) lists every rule.

## dbt

**A column dropped from a model without an enforced contract is a warning, not breaking.** Without `contract: {enforced: true}`, the YAML is only documentation: dbt does not hold the model to it, so a column can leave the YAML and stay in the table, or the other way round. The files cannot prove which it was. With an enforced contract, the same change is breaking. Use `--strict` if you want warnings to fail too.

Only a contract stated on the model itself counts. One that is inherited from `dbt_project.yml` is not seen. When something in that file changes that can reach a model, such as `models`, `vars` or `data_tests`, the result is `unknown` and names the changed keys. The same goes for a model whose file moves to a folder that has other settings there.

## Content models

`check` also compares the content models of three systems: Strapi 4 and 5 (`schema.json` and `src/components`), WordPress Advanced Custom Fields (`acf-json`) and Drupal configuration exports (content types, vocabularies, fields). They are found by their place and content; there is nothing to set up. A removed or renamed field or a new required field is `breaking`, and so is another type, unless the new one takes all that the old one took; a setting the tool cannot judge is `unknown`. Expect `unknown` often, above all with ACF clone fields, plugins and a type that the tool does not know. [docs/RULES.md](docs/RULES.md#content-models) has every rule.

It sees only what is in these files. It does not read content types, fields or field groups made in code (Strapi plugins, ACF in PHP, Drupal modules), ACF post types and taxonomies, other Drupal configuration such as views, displays, translations and overrides of base fields, Strapi 3, or ACF JSON kept in a folder with another name.

## What it does not do

- A YAML schema file with another name is checked only when `--schemas` matches it, or where a `$ref` leads to it. A `$schema` inside it does not change that.
- It does not judge what YAML readers take in different ways, such as `yes`, `no`, a date without quotes, a key that is not text or a merge key `<<`. There it says `unknown`. See [docs/RULES.md](docs/RULES.md#schema-files-written-in-yaml).
- It does not compare data, and it does not connect to a warehouse.
- It does not read Avro, SQL or OpenAPI.
- It does not work out what a dbt model inherits from `dbt_project.yml`.
- In dbt YAML it looks only at `models:`. Sources, seeds and snapshots are not checked, and neither is a model that has no YAML entry.
- It does not read SQL. A setting in a `config()` block of a model file is not seen.
- It does not fetch a `$ref` that leads outside the repository, so it does not check what is there. If the text of one changes, the result is `unknown`.
- It does not follow every name. Where a `$ref` leads into a file by a name that the tool does not find there, such as an `id` in draft 4, every change in the files read together is `breaking` or `unknown`. See [docs/RULES.md](docs/RULES.md#references-that-the-tool-cannot-follow).
- It does not check a partial clone (`git clone --filter`) that lacks the files it needs. It stops with exit code 3.

## How it differs

- **dbt's own contract checks** compare a project with a saved manifest and need dbt installed; this reads only YAML and file names, so it needs less and sees less.
- **oasdiff** compares OpenAPI documents, which this tool does not read; if your schemas live in an OpenAPI file, use oasdiff.

## Which files it reads

`check` reads both revisions from git, and takes the new one from your working tree unless you name a commit. `diff` reads two files from disk. Files it looks at, under the current folder:

- `*.schema.json`, `*.schema.yaml` and `*.schema.yml`, and any `.json` file whose top-level `$schema` names json-schema.org
- `.yml` and `.yaml` files with a top-level `models:`, in or below a folder that has a `dbt_project.yml`
- the `dbt_project.yml` that applies to them
- any file in the repository that a `$ref` in those schemas leads to, wherever it is
- the [content model](#content-models) files
- otherwise nothing inside `node_modules`, `target`, `dbt_packages` or `dist`

`--schemas '<glob>'` and `--dbt '<glob>'` replace the first and second line. Both can be repeated. A YAML file that `--schemas` matches is read as a schema. A file with a top-level `models:` in a dbt project stays a dbt file. Run `schema-breakcheck --help` for the rest.

## The Action in detail

It always writes the result to the job summary. It posts one comment on the pull request when there is something to look at, and keeps that comment up to date. When every change is safe or nothing changed, it posts none, and a comment from an earlier run is updated to say that the changes are gone. A pull request from a fork has a read-only token, so there the comment is left out and the check result stays the same.

| Input | Default | |
|---|---|---|
| `base` | base commit of the pull request | compared through the merge base |
| `strict` | `false` | fail on warnings and on `unknown` too |
| `schemas`, `dbt` | the files listed above | globs, one per line |
| `comment` | `true` | post and update the comment |
| `coremodels-link` | `true` | end the comment with the line about the schema visualizer and CoreModels when something is breaking |
| `github-token` | `${{ github.token }}` | used for the comment |
| `working-directory` | `.` | only files under this folder are checked |

Outputs: `result` (`breaking`, `unknown`, `warning`, `safe`, `no-files` or `error`), `breaking`, `warnings` and `unknown` (counts).

When something is breaking, the comment ends with one line that links to a free JSON Schema visualizer and names CoreModels. Both are made by the company that makes this tool. The link carries `utm` tags, so that we can count visits that come from it; nothing else is counted. `coremodels-link: false` turns the line off. The comment is the only network use, and only the Action makes it.

## Library

```ts
import { diffJsonSchema, diffDbt, summarize } from 'schema-breakcheck';

const changes = diffJsonSchema(oldSchema, newSchema, { file: 'order.schema.json' });
console.log(summarize(changes).class);

// dbt: a path and the text of the file, for each revision
diffDbt({ 'models/orders.yml': oldText }, { 'models/orders.yml': newText });
```

## Help us make it better

The most useful thing you can send is a wrong answer: [the two versions of the schema and the line the tool printed](https://github.com/coherera/schema-breakcheck/issues/new/choose). When the answer was wrong, your example becomes a test that every later change has to pass. If you would like to write code, the [good first issues](https://github.com/coherera/schema-breakcheck/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) say where to start and how we both know it is done. You get a first answer within two business days; [MAINTAINERS.md](https://github.com/coherera/schema-breakcheck/blob/main/MAINTAINERS.md) says who answers, and how.

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). What changed in each version is in [CHANGELOG.md](https://github.com/coherera/schema-breakcheck/blob/main/CHANGELOG.md). To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md) and [MAINTAINERS.md](https://github.com/coherera/schema-breakcheck/blob/main/MAINTAINERS.md). To report a security problem, see [SECURITY.md](SECURITY.md).

Made by [ARAMAI](https://aramai.net), which also makes CoreModels, and published under its `coherera` organisation on GitHub.
