# What counts as breaking

schema-breakcheck compares two revisions of a schema and puts each change in one of four classes.

| Class | Meaning | Exit |
|---|---|---|
| `breaking` | Data that was valid is now rejected, or something readers relied on is gone. | 1 |
| `warning` | Readers may now meet something they did not meet before, or the files cannot prove it either way. | 0, or 1 with `--strict` |
| `safe` | Neither. | 0 |
| `unknown` | The tool cannot decide. It says so. It never reports `safe` instead. | 2, also with `--strict`; 1 if anything is also breaking, or a warning with `--strict`. The GitHub Action shows `unknown` and passes, unless `strict` is on |

**Whose point of view.** A JSON Schema is judged for the people who send data against it (`breaking` when their data is now rejected) and then for the people who read it (`warning` when they may meet something new). A dbt model is an output, so it is judged only for the people who query it. A check that gets stricter on your own data can fail your build, but it does not break them.

`unknown` is decided on CHANGE. A construct the tool does not analyse is fine while both revisions are deeply equal (key order ignored). A changed target of an unchanged `$ref` counts as a change.

## JSON Schema (drafts 7, 2019-09, 2020-12)

| Rule | Change | Class |
|---|---|---|
| JS001 | property removed from `properties` | breaking |
| JS002 | property added, not required. When a pattern in `patternProperties` or a schema in `additionalProperties` or `unevaluatedProperties` already covered the name, the new schema is also compared with that one, which can add JS005 and others. JS900 is added when the tool cannot tell what covered the name before, or when another part of the schema for the same object already names it: see [What judged it before](#what-judged-it-before). Another `anyOf` branch does not count: when the `kind: b` branch gains `value`, that is safe although the `kind: a` branch has a `value`, and `{"kind": "b", "value": 5}` can now be rejected | safe |
| JS003 | name added to `required` (existing or new property) | breaking |
| JS004 | name removed from `required` | warning |
| JS005 | allowed `type` set loses a member (`integer` counts as part of `number`; a missing `type` allows every type); a schema becomes `false`, or a property is added as `false` | breaking |
| JS006 | allowed `type` set only gains members; a schema stops being `false` | warning |
| JS007 | `enum` value removed, `enum` added, `const` added or changed. A `const` that is swapped for an `enum`, or the other way round, is compared as an `enum` with one value, so `const: a` and `enum: [a]` are the same | breaking |
| JS008 | `enum` value added, `enum` or `const` removed | warning |
| JS009 | limit tightened: higher `minimum`, `exclusiveMinimum`, `minLength`, `minItems`, `minProperties`; lower matching `max*`; limit added; `uniqueItems` turned on | breaking |
| JS010 | limit loosened or removed, `uniqueItems` turned off | warning |
| JS011 | `pattern` or `multipleOf` added or changed | breaking |
| JS012 | `pattern` or `multipleOf` removed | warning |
| JS013 | `format` added, changed or removed (many validators do not enforce it) | warning |
| JS014 | `additionalProperties` becomes `false`, or goes from absent or `true` to a schema. When it is added beside `unevaluatedProperties`, it is compared with that one, or is JS900 when the two cannot be compared | breaking |
| JS015 | `additionalProperties` loosened | warning |
| JS016 | schema file removed, and git finds no file it moved to | breaking |
| JS017 | `title`, `description`, `examples`, `default`, `$comment`, `deprecated`, `readOnly`/`writeOnly`, `markdownDescription` or any `x-` keyword changed (editors and generators read these, validators do not). Not `x-kubernetes-` keywords: the Kubernetes API server enforces some of them, so they are JS900 | safe |
| JS018 | `patternProperties`. A pattern kept in both revisions is compared like a property. A pattern added is breaking (data under it is now constrained), or a warning when the old `additionalProperties` was `false` (or `unevaluatedProperties` was, with nothing else that evaluates properties) and no declared property and no existing pattern can match the same names. A pattern removed is a warning, or breaking when `additionalProperties` is now `false` or a schema; JS900 is added when the schema uses `unevaluatedProperties` or `unevaluatedItems` | as stated |
| JS019 | `anyOf`: branches only added | warning |
| JS020 | `anyOf` or `allOf` where exactly one branch differs, in the same place, and every change inside it is `safe` or `warning`; `oneOf` where exactly one branch differs, in the same place, and only in JS017 keywords (a branch that accepts more can make data match twice) | the class of those changes |
| JS021 | schema file moved, as git's rename detection sees it. Its content is compared with the new place as well | warning |
| JS900 | any other change inside `allOf`, `anyOf` or `oneOf` (the order of the branches means nothing); a keyword such as `type`, `properties` or `items` that moved from a schema into one of them, or out of it; any change inside `not`, `if`/`then`/`else`, `propertyNames`, `contains`, `prefixItems`, `dependent*`, `unevaluated*`, or in a keyword not listed here. See also the list below | unknown |
| JS903 | `exclusiveMinimum` or `exclusiveMaximum` written as a boolean (draft 4), when it or its limit changed | unknown |
| JS901 | a `$ref` that cannot be resolved inside the repository, when its text changed or only one revision can resolve it; a `$ref` to something in the repository that changed and cannot be read, or whose `$id` several different files have; a `$ref` that matches a file only when case is ignored, when that file changed | unknown |
| JS902 | a file that cannot be parsed, or a symbolic link that changed and cannot be followed inside the repository | unknown |

**JS900 is also reported when**

- a number with more than 15 digits changed, because JavaScript would round it
- a definition in `$defs` or `definitions` that nothing in its file uses was removed, or changed in a way that is not `safe`
- `additionalProperties`, `items` or a pattern was removed from a schema that uses `unevaluatedProperties` or `unevaluatedItems`
- keywords beside a `$ref` changed in draft 7 or older (the draft ignores them, some validators do not), or overlap with the target in a way that cannot be compared
- one place has more than 5000 changes, or the schema is nested too deeply to compare

**One convention to know.** Adding an optional property is `safe`. In a schema that allows any extra property, data that already carried an undeclared property with that name and another type would now be rejected. Schemas are almost never read that way, and flagging every new field would make the tool useless, so it is not reported. It holds only while the schema says nothing about undeclared properties; the next table lists the keywords that do.

### What judged it before

A property that is added to `properties`, or an `items` that is added, may have been judged by another keyword until then. This is what happens when that keyword itself stays the same.

| Keyword that was already there | A property is added |
|---|---|
| none, or `additionalProperties` or `unevaluatedProperties` that is `true` or `{}` | `safe`, by the convention |
| `additionalProperties: false` | `safe`: the name was not allowed before |
| `additionalProperties` with a schema, or a matching pattern in `patternProperties` | compared with that schema |
| `unevaluatedProperties` with a schema, or `false` | the same as `additionalProperties`. With a schema, `unknown` when `allOf`, `anyOf`, `oneOf`, `if`, `dependentSchemas`, `$ref` or `$dynamicRef` stands beside it, because those may have evaluated the name. With `false`, `unknown` when one of those names it, may allow every name, or cannot be read. In draft 7, which does not have the keyword, a schema is `unknown` and `false` is ignored |
| `propertyNames` that is not `true` or `{}` | `unknown`, unless one of the rows above already compared the property or ruled it out |
| `dependentRequired`, `dependentSchemas` or `dependencies` that names it | `unknown` |
| `allOf`, `anyOf`, `oneOf`, `if`/`then`/`else`, `not`, a `$ref` beside it or a parent, `const` or `enum` that names it, or has a matching pattern or a schema for undeclared properties | `unknown` |
| `minProperties`, `maxProperties` | `safe`, by the convention: they count properties and name none |

| Keyword that was already there | `items` is added, or changes |
|---|---|
| `unevaluatedItems` with a schema, or `false` | an added `items` is compared with it, or `unknown` when `contains` or one of the keywords above stands beside it, and in draft 7. A removed `items` is `unknown` |
| `contains` | `items` is compared as usual. A property added inside `items` is `unknown` when the `contains` schema names it |
| `prefixItems`, `items` as a list, `additionalItems` | they judge other items than `items` does. Any change to them is `unknown` |

A property that is removed or gets narrower is never `safe`, whatever stands beside it: it is `breaking`, or `unknown` in the places listed under JS900. A schema without a `$schema` is read like 2019-09 and later.

The test suite runs these keywords, alone and in pairs, against [ajv](https://ajv.js.org) in all three drafts: when ajv accepts data under the old schema and rejects it under the new one, the answer has to be `breaking` or `unknown`, or the convention above has to be the only reason.

The same rules apply inside `properties`, `items` and a schema-valued `additionalProperties`. Moving an identical schema behind a `$ref` is safe.

**`$ref`.** Every `$ref` whose target is in the repository is resolved, each in its own revision, so a change in a shared definition is reported where it is used. The target may be JSON or YAML, may lie outside the globs, and may be named by a relative path, a path from the top of the repository, or a URL that equals the `$id` of a file. Files searched for an `$id` are `.json`, `.yml`, `.yaml`, `.jsonschema` and `.schema` files up to 20 MB, files that match the schema globs, and files without a dot in their name up to 1 MB (JSON only, and only when the repository has at most 2000 of them). An `$id` in any other file is not found, and a reference to it counts as external. A reference to anything outside the repository is not fetched. While its text stays the same, nothing is reported, and **its content is not checked**.

**Symbolic links.** A link to a file or a folder in the repository is followed, and what it leads to is compared, for schemas and for dbt files. A relative `$ref` in a linked schema is looked up next to the link and next to the file. A link that leads out of the repository, into a submodule or nowhere is listed as skipped, and is JS902 or DBT902 when it changed.

## dbt (property YAML only: no dbt install, no manifest, no warehouse)

| Rule | Change | Class |
|---|---|---|
| DBT001 | model removed from YAML and no model file with its name remains; or its YAML stays and its model file, or the file of one of its versions, was removed | breaking |
| DBT002 | model removed from YAML but a model file with its name remains (no longer described) | warning |
| DBT003 | column removed, contract enforced in the old revision | breaking |
| DBT004 | column removed, contract not enforced (YAML is only documentation there) | warning |
| DBT005 | `data_type` changed, contract enforced in the old revision | breaking |
| DBT006 | `data_type` changed, contract not enforced | warning |
| DBT007 | contract enforcement turned off (readers lose a guarantee; dbt also treats it as breaking) | breaking |
| DBT008 | `not_null` or `unique` removed (as `tests`, `data_tests` or `constraints`) | warning |
| DBT009 | `accepted_values` values added, or the check removed | warning |
| DBT010 | `accepted_values` values removed | safe |
| DBT011 | model or column added, contract turned on, description changed, `meta` or `tags` changed; `data_type` stated for the first time without an enforced contract, or respelled (case, spaces, `int`/`integer`, `bool`/`boolean`, `decimal`/`numeric`) | safe |
| DBT012 | a test or constraint added | safe |
| DBT013 | `alias`, `schema` or `database` changed (readers query the old name) | breaking |
| DBT014 | `enabled` set to false | breaking |
| DBT015 | `access` narrowed (`public` to `protected` or `private`, `protected` to `private`; `protected` when not stated) | breaking |
| DBT016 | any other test or constraint removed or weakened (`relationships`, `check`, a custom test) | warning |
| DBT018 | `materialized` changed to `ephemeral` (the table or view is no longer built) | breaking |
| DBT017 | `materialized` changed to any other stated value, `docs`, `persist_docs`, indexes, clustering, partitioning or hooks changed; `access` widened; `enabled` set to true; `group` changed while the YAML of the model states `access: public` or `protected` | safe |
| DBT019 | `name`, `profile`, `quoting`, `model-paths` (or its old name `source-paths`), `vars` or anything under `models` changed in `dbt_project.yml`, or that file was removed while models below it are still described. The changed keys are named. Which models they reach is not worked out. Other keys in that file are ignored. Also reported on a model whose file moved to a folder for which `models` in that file has other settings, unless they are only tags, docs, meta, indexes, hooks or a `materialized` that still builds something | unknown |
| DBT020 | `group` changed on a model whose `access` is `private` in both revisions (the models of its old group can no longer use it) | breaking |
| DBT901 | any other key changed on a model or a column that exists in both revisions. This includes `materialized` removed or set to a Jinja expression (either can mean `ephemeral`), a contract that goes between not stated and stated as not enforced, and settings of a test such as `name` or `store_failures`. Also `group` changed on a model whose YAML does not state `access`, which may be set in `dbt_project.yml` or in SQL | unknown |
| DBT900 | a model with `versions:` whose `versions` block or `latest_version` changed | unknown |
| DBT902 | YAML that cannot be parsed, a symbolic link that changed and cannot be followed inside the repository, `models` that is not a list of named entries, or a model that is described more than once and changed | unknown |

Contract enforcement is read from the model's own `config.contract.enforced` (or `contract.enforced`). If it is inherited from `dbt_project.yml`, it is NOT seen, and the result says `contract: not stated here` on each DBT004 and DBT006.

On a model, write `contract`, not `+contract`. dbt's documentation says that [the `+` prefix does not apply to `config` in a `.yml` file](https://docs.getdbt.com/reference/resource-configs/plus-prefix), so `config: {+contract: {enforced: true}}` on a model is read as a contract that is not stated, and a change to that key is DBT901.

A model file is a `.sql` or `.py` file under the `model-paths` of its `dbt_project.yml` (`source-paths`, its old name, when only that is stated; `models` when neither is). A script with the same name elsewhere is not one.

Settings are read from the top level of a model and from its `config`. Settings in a `config()` block inside a `.sql` file are not seen. What a model inherits from `dbt_project.yml` is not worked out either; a change there is DBT019.
