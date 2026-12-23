# What counts as breaking

schema-breakcheck compares two revisions of a schema and puts each change in one of four classes.

| Class | Meaning | Exit |
|---|---|---|
| `breaking` | Data that was valid is now rejected, or something readers relied on is gone. | 1 |
| `warning` | Readers may now meet something they did not meet before, or the files cannot prove it either way. | 0, or 1 with `--strict` |
| `safe` | Neither, and the tool has a proof of it. The JSON output names the proof in `proof`. | 0 |
| `unknown` | The tool cannot decide. It says so. It never reports `safe` instead. | 2, also with `--strict`; 1 if anything is also breaking, or a warning with `--strict`. The GitHub Action shows `unknown` and passes, unless `strict` is on |

**Whose point of view.** A JSON Schema is judged for the people who send data against it (`breaking` when their data is now rejected) and then for the people who read it (`warning` when they may meet something new). A dbt model is an output, so it is judged only for the people who query it. A check that gets stricter on your own data can fail your build, but it does not break them.

`unknown` is decided on CHANGE. A construct the tool does not analyse is fine while both revisions are deeply equal (key order ignored). A changed target of an unchanged `$ref` counts as a change.

**No proof, no `safe`.** Every rule that can answer `safe` has to name one of the proofs below. The code has one place that gives a change its class, and it turns `safe` without a proof into `unknown`.

| Proof | What it says | Rules |
|---|---|---|
| `annotation` | the keyword is on the list in JS017, and validators ignore those | JS017 |
| `not allowed before` | the object did not allow the property at all, and nothing around the object turns that answer around | JS002 |
| `accepts all that was accepted` | the new schema was compared with every schema that judged the property until now and does not reject more, and nothing around the object turns that answer around | JS002 |
| `convention` | nothing but the open object itself allowed the property: see [The convention](#the-convention) | JS002 |
| `documentation` | dbt does not use the text to build or name anything | DBT011 |
| `new name` | the model had no file, or the column was not in the YAML, so nobody could rely on it from there | DBT011 |
| `stricter check` | every check that was there is still there, or one that is as strict in its place | DBT010, DBT011, DBT012 |
| `same type` | the type is made of plain words and numbers, and only case, spaces or a known second name differ | DBT011 |
| `same relation` | something with the same name is still built, and only how it is built or stored differs | DBT017 |
| `more access` | whoever could query the model still can | DBT017 |

JS020 passes on the proof of the change inside the branch.

## JSON Schema (drafts 7, 2019-09, 2020-12)

| Rule | Change | Class |
|---|---|---|
| JS001 | property removed from `properties` | breaking |
| JS002 | property added, not required, and there is a proof that this is safe. Without one the rule is JS900. When a pattern in `patternProperties` or a schema in `additionalProperties` or `unevaluatedProperties` already covered the name, the new schema is compared with that one, and what is stricter is reported as JS005 and others instead: see [What judged it before](#what-judged-it-before). Another `anyOf` branch does not count: when the `kind: b` branch gains `value`, that is safe although the `kind: a` branch has a `value`, and `{"kind": "b", "value": 5}` can now be rejected | safe |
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

- a property was added and the tool cannot prove that this is safe. The message says what stands in the way
- a number with more than 15 digits changed, because JavaScript would round it
- a definition in `$defs` or `definitions` that nothing in its file uses was removed, or changed in a way that is not `safe`
- `additionalProperties`, `items` or a pattern was removed from a schema that uses `unevaluatedProperties` or `unevaluatedItems`
- two keywords differ and no rule above says something about it
- keywords beside a `$ref` changed in draft 7 or older (the draft ignores them, some validators do not), or overlap with the target in a way that cannot be compared
- a `$dynamicRef` or `$recursiveRef` changed or what it points to did, or it stands inside a keyword that is not analysed (`not`, `if`, a changed `oneOf` and so on) and anything in the file changed that validators read. Only `#` for the whole file is followed elsewhere
- one place has more than 5000 changes, or the schema is nested too deeply to compare

### The convention

Adding an optional property to an open object is `safe`, although data that already carried an undeclared property with that name and another type is now rejected. Schemas are almost never read that way, and flagging every new field would make the tool useless. This is the only data the tool leaves out of account, and only when nothing but the open object itself allowed the name. Exactly:

<!-- convention:start (the tests read the names of the conditions from here) -->
Data that was valid and is now rejected does not count when it has an added property for which all of this is true:

1. **Any value.** The old schema also accepts the data with any other value under that name. (A value that makes two items of an array equal does not count: `uniqueItems` compares whole items, and names no property.)
2. **Any name.** The old schema also accepts the data when the property has another name, one that stands nowhere in the schema.
3. **Nothing else.** With that name instead, the new schema accepts the data as well.
<!-- convention:end -->

### What judged it before

A property that is added to `properties`, or an `items` that is added, may have been judged by something else until then. This is what happens when that stays the same.

First, the object itself:

| What the object said about the name | A property is added |
|---|---|
| nothing, or `additionalProperties` or `unevaluatedProperties` that is `true` or `{}` | the next step decides |
| `additionalProperties: false` | `safe` (`not allowed before`), except inside a keyword that can turn the answer around (`not`, `if`, `oneOf`, `contains`), where the next step decides |
| a pattern in `patternProperties` that matches, or else a schema in `additionalProperties` | compared with that schema. What it accepts is all still accepted: `safe`, with the same exception, where it is `unknown` |
| `unevaluatedProperties` with a schema, or `false`, and no keyword beside it that may have evaluated the name | the same as `additionalProperties` |
| a pattern that the tool does not run | `unknown`. It does not run a pattern with a repeated group, a back-reference, more than three `*` or `+`, or more than 500 characters, and it does not guess |

Then, for the convention, everything else that applies to the object or to a value that holds it. The tool walks from the root of the old schema to every place where the object can stand, through every `$ref` and every `allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `dependentSchemas`, `items` and so on, and collects all the schemas that apply on the way. The answer is `safe` only when every keyword of all of them is one of these:

- **A keyword that cannot tell one property name from another and does not look at the value of a property.** This is a closed list: the ones that say nothing about data (`$schema`, `$id`, `$anchor`, `$defs` and so on, annotations, and keywords that only editors read, such as `enumDescriptions`), the ones that look at a type, a number or a string (`type`, `maximum`, `pattern`, `format` and so on), and the ones that count (`minProperties`, `maxItems` and so on).
- **A keyword that the tool evaluates, and that says nothing about the name.** `properties`, `required`, `patternProperties`, `additionalProperties`, `unevaluatedProperties`, `propertyNames`, `dependentRequired`, `dependentSchemas`, `dependencies`, `const` and `enum`. A `const` or `enum` counts at any height: `enum: [{"o": {"note": 5}}]` at the root says something about `note` inside `o`.

Everything else makes the answer `unknown`: a keyword the tool has never heard of, one that does not have the form it should have, a `$ref` that cannot be resolved inside the repository, a pattern the tool does not run, a `$dynamicRef` or `$recursiveRef` anywhere the walk gets to, and a schema with more than 400,000 places.

| Keyword that was already there | `items` is added, or changes |
|---|---|
| `unevaluatedItems` with a schema, or `false` | an added `items` is compared with it, or `unknown` when `contains` or one of the keywords above stands beside it, and in draft 7. A removed `items` is `unknown` |
| `contains` | `items` is compared as usual. A property added inside `items` is `unknown` when the `contains` schema names it |
| `prefixItems`, `items` as a list, `additionalItems` | they judge other items than `items` does. Any change to them is `unknown` |

A property that is removed or gets narrower is never `safe`, whatever stands beside it: it is `breaking`, or `unknown` in the places listed under JS900. A schema without a `$schema` is read like 2019-09 and later.

Two tests have [ajv](https://ajv.js.org) as the judge: when it accepts data under the old schema and rejects it under the new one, the answer has to be `breaking` or `unknown`, or the convention above has to be the only reason. One runs a table of keywords, alone and in pairs. The other makes random schemas from every keyword of the three drafts, at every depth, and random edits of them. The test suite runs a few thousand of those, and `node test/fuzz/run.mjs --pairs 2000000 --workers 8` runs as many as you like. A test shows mistakes and cannot show that there are none. ajv ignores keywords it does not know, and it is no judge of a few mixes of keywords that it does not handle as the drafts say, which `test/fuzz/run.mjs` lists.

The same rules apply inside `properties`, `items` and a schema-valued `additionalProperties`. Moving an identical schema behind a `$ref` is safe.

**`$ref`.** Every `$ref` whose target is in the repository is resolved, each in its own revision, so a change in a shared definition is reported where it is used. The target may be JSON or YAML, may lie outside the globs, and may be named by a relative path, a path from the top of the repository, or a URL that equals the `$id` of a file. Files searched for an `$id` are `.json`, `.yml`, `.yaml`, `.jsonschema` and `.schema` files up to 20 MB, files that match the schema globs, and files without a dot in their name up to 1 MB (JSON only, and only when the repository has at most 2000 of them). An `$id` in any other file is not found, and a reference to it counts as external. A reference to anything outside the repository is not fetched. While its text stays the same, nothing is reported about it, and **its content is not checked**. A property that is added to an object which such a reference also applies to is `unknown`. A schema outside the repository that refers to one of yours is not seen: it may say something about an added property too.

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
| DBT010 | `accepted_values` values removed, and nothing else about the check got weaker | safe |
| DBT011 | model or column added; a model that had a file is now described; contract turned on; description, `meta` or `tags` changed; `data_type` stated for the first time without an enforced contract, or respelled (case, spaces, `int`/`integer`, `bool`/`boolean`, `decimal`/`numeric`) when it is made of plain words and numbers | safe |
| DBT012 | a test or constraint added, or made to apply in full | safe |
| DBT013 | `alias`, `schema` or `database` changed (readers query the old name) | breaking |
| DBT014 | `enabled` set to false | breaking |
| DBT015 | `access` narrowed (`public` to `protected` or `private`, `protected` to `private`; `protected` when not stated) | breaking |
| DBT016 | any other test or constraint removed or weakened (`relationships`, `check`, a custom test) | warning |
| DBT018 | `materialized` changed to `ephemeral` (the table or view is no longer built) | breaking |
| DBT017 | `materialized` under `config` changed to `table`, `view`, `incremental`, `materialized_view`, `dynamic_table` or `streaming_table`; `docs`, `persist_docs`, indexes or clustering changed; `access` widened; `enabled` set to true or no longer false; `group` changed while the YAML of the model states `access: public` or `protected` | safe |
| DBT019 | a key of `dbt_project.yml` changed, or that file was added above, or removed from above, models that are described in both revisions. The changed keys are named. Which models they reach is not worked out. Left out are only keys that have nothing to do with how a model is built, named or tested: `version`, `config-version`, `require-dbt-version`, the paths of anything but models and macros, `clean-targets`, and the sections for seeds, snapshots, sources, exposures, metrics, semantic models, saved queries and unit tests. Also reported on a model whose file moved to a folder for which `models` in that file has other settings, unless they are only tags, docs, meta, indexes, clustering or a `materialized` from the list in DBT017 | unknown |
| DBT020 | `group` changed on a model whose `access` is `private` in both revisions (the models of its old group can no longer use it) | breaking |
| DBT901 | any other key changed on a model or a column that exists in both revisions, and any change the tool has no proof for. This includes hooks (they run any SQL), partitioning (queries can depend on it), `materialized` removed or set to an expression or to a materialization that is not listed in DBT017, a contract that goes between not stated and stated as not enforced or that an expression now decides, a constraint of another type than dbt names, and settings of a test such as `name` or `store_failures`. Also `group` changed on a model whose YAML does not state `access`, and the order of the columns when a contract is or may be enforced, because dbt then builds them in that order | unknown |
| DBT900 | a model with `versions:` whose `versions` block or `latest_version` changed | unknown |
| DBT902 | YAML that cannot be parsed, a symbolic link that changed and cannot be followed inside the repository, `models` that is not a list of named entries, or a model that is described more than once and changed | unknown |

Contract enforcement is read from the model's own `config.contract.enforced` (or `contract.enforced`). If it is inherited from `dbt_project.yml`, it is NOT seen, and the result says `contract: not stated here` on each DBT004 and DBT006.

On a model, write `contract`, not `+contract`. dbt's documentation says that [the `+` prefix does not apply to `config` in a `.yml` file](https://docs.getdbt.com/reference/resource-configs/plus-prefix), so `config: {+contract: {enforced: true}}` on a model is read as a contract that is not stated, and a change to that key is DBT901.

A model file is a `.sql` or `.py` file under the `model-paths` of its `dbt_project.yml` (`source-paths`, its old name, when only that is stated; `models` when neither is). A script with the same name elsewhere is not one.

**A model that gets its first YAML.** When its `.sql` or `.py` file was there before, what the YAML says is compared with a model that says nothing, so `enabled: false` in it is DBT014. When there was no file, the model is new.

**Defaults.** `alias` equal to the name of the model, `access: protected`, `enabled: true` and `severity: error` mean the same as saying nothing, unless `dbt_project.yml` says something else. When the tool finds the setting there, or cannot see that file, it is DBT901 when one of them is removed, and when one is added that could take something away.

**What is not seen.** The tool reads YAML and the names of files. SQL, macros and the jobs that run dbt can read `tags`, `meta` and every other setting, and it does not see what they do with them.

Settings are read from the top level of a model and from its `config`. dbt reads only some of them at the top level, so moving any but `access`, `docs`, `meta` and `tags` into or out of `config` is DBT901. Settings in a `config()` block inside a `.sql` file are not seen. What a model inherits from `dbt_project.yml` is not worked out either; a change there is DBT019.
