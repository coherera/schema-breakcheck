# Run it with pre-commit

[pre-commit](https://pre-commit.com) runs checks before git makes a commit. schema-breakcheck works there as a local hook. This page gives a configuration that stops a commit with a breaking change, and says what to do with `unknown`.

## The configuration

Put this in `.pre-commit-config.yaml` at the root of your repository:

```yaml
repos:
  - repo: local
    hooks:
      - id: schema-breakcheck
        name: schema-breakcheck
        entry: schema-breakcheck check
        language: node
        additional_dependencies: ["github:coherera/schema-breakcheck#v0.1.0"]
        pass_filenames: false
        files: \.(json|ya?ml)$
```

Then run `pre-commit install` once. The first commit after that installs the tool from the `v0.1.0` tag on GitHub, which needs the network and takes a moment. Later commits reuse it. To move to a newer release, change the tag.

- `language: node` with `additional_dependencies` lets pre-commit install the tool itself, with Node 20 or newer. The package is not on npm yet, so it comes from the git tag. `dist/` is committed, so nothing is built.
- `pass_filenames: false`: the tool compares two revisions and takes no file names.
- `files` skips the hook when a commit changes no JSON or YAML file. Remove the line, or add `always_run: true`, if a `$ref` in your schemas leads to files with other names.

## What it compares

`check` compares the working tree with the merge base of `origin/HEAD`, `origin/main` or `origin/master`. pre-commit puts unstaged changes aside while hooks run, so the working tree is what you are about to commit. This means that the hook judges everything on your branch since the merge base, not only the new commit.

If your repository has no such remote branch, the tool stops with exit code 3. Name the base in the hook:

```yaml
        args: [--base, main]
```

## A try

In a repository with `schemas/order.schema.json` whose `currency` allows `"EUR"`, `"GBP"` and `"USD"`, remove `"GBP"` and commit:

```console
$ git commit -m "Drop GBP"
schema-breakcheck........................................................Failed
- hook id: schema-breakcheck
- exit code: 1

breaking JS007  schemas/order.schema.json /properties/currency/enum
         enum no longer allows "GBP".

Breaking changes found: 1 breaking, 0 unknown, 0 warning, 0 safe.
checked 1 of 1 files
```

The commit is not made. Adding an optional property instead passes, and the commit goes through.

## Exit code 2 and `unknown`

The tool exits with 2 when something could not be judged and nothing is breaking. pre-commit reads every exit code other than 0 as a failure, so with the configuration above an `unknown` stops the commit too:

```console
$ git commit -m "Point customer at v2"
schema-breakcheck........................................................Failed
- hook id: schema-breakcheck
- exit code: 2

unknown  JS901  schemas/order.schema.json /properties/customer/$ref
         $ref changed from "https://example.com/customer.schema.json" to "https://example.com/v2/customer.schema.json"; neither can be resolved inside the repository.

Some changes could not be judged: 0 breaking, 1 unknown, 0 warning, 0 safe.
checked 1 of 1 files
```

We suggest that you keep this. An `unknown` is a change that somebody should look at, and a commit is a good time for it. When you have looked and the change is fine, skip the hook for that one commit:

```sh
SKIP=schema-breakcheck git commit -m "Point customer at v2"
```

If you would rather let `unknown` pass with the report shown, as the GitHub Action does by default, wrap the command. This needs a POSIX `sh`:

```yaml
        entry: sh -c 'schema-breakcheck check; code=$?; [ "$code" -eq 2 ] && exit 0; exit "$code"'
        verbose: true
```

`verbose: true` makes pre-commit print the report also when the hook passes. To go the other way and stop a commit on warnings too, add `args: [--strict]`.
