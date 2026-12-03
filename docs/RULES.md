# What counts as breaking

schema-breakcheck compares two revisions of a schema and puts each change in one of four classes.

| Class | Meaning | Exit |
|---|---|---|
| `breaking` | Data that was valid is now rejected, or something readers relied on is gone. | 1 |
| `warning` | Readers may now meet something they did not meet before, or the files cannot prove it either way. | 0, or 1 with `--strict` |
| `safe` | Neither. | 0 |
| `unknown` | The tool cannot decide. It says so. It never reports `safe` instead. | 2, or 1 if anything is also breaking. The GitHub Action shows it and passes, unless `strict` is on |

**Whose point of view.** A JSON Schema is judged for the people who send data against it (`breaking` when their data is now rejected) and then for the people who read it (`warning` when they may meet something new). A dbt model is an output, so it is judged only for the people who query it. A check that gets stricter on your own data can fail your build, but it does not break them.

`unknown` is decided on CHANGE. A construct the tool does not analyse is fine while both revisions are deeply equal (key order ignored).

## JSON Schema (drafts 7, 2019-09, 2020-12)

| Rule | Change | Class |
|---|---|---|
| JS001 | property removed from `properties` | breaking |
| JS002 | property added, not required | safe |
| JS003 | name added to `required` (existing or new property) | breaking |
| JS004 | name removed from `required` | warning |
| JS005 | allowed `type` set loses a member (`integer` counts as part of `number`; a missing `type` allows every type) | breaking |
| JS006 | allowed `type` set only gains members | warning |
| JS007 | `enum` value removed, `enum` added, `const` added or changed | breaking |
| JS008 | `enum` value added, `enum` or `const` removed | warning |
| JS009 | limit tightened: higher `minimum`, `exclusiveMinimum`, `minLength`, `minItems`, `minProperties`; lower matching `max*`; limit added; `uniqueItems` turned on | breaking |
| JS010 | limit loosened or removed, `uniqueItems` turned off | warning |
| JS011 | `pattern` or `multipleOf` added or changed | breaking |
| JS012 | `pattern` or `multipleOf` removed | warning |
| JS013 | `format` added, changed or removed (many validators do not enforce it) | warning |
| JS014 | `additionalProperties` becomes `false`, or goes from absent or `true` to a schema | breaking |
| JS015 | `additionalProperties` loosened | warning |
| JS016 | schema file removed | breaking |
| JS017 | `title`, `description`, `examples`, `default`, `$comment`, `deprecated`, `readOnly`/`writeOnly`, `markdownDescription` or any `x-` keyword changed (editors and generators read these, validators do not) | safe |
| JS018 | `patternProperties`: a pattern kept in both revisions is compared like a property; a pattern added is breaking (data under it is now constrained); a pattern removed is a warning, or breaking when `additionalProperties` is `false` or a schema | as stated |
| JS019 | `anyOf`: branches only added | warning |
| JS020 | `anyOf`, `oneOf` or `allOf` where exactly one branch differs and every change inside it is `safe`, or (`anyOf` and `allOf` only) `safe` or `warning` | the class of those changes |
| JS900 | any other change inside `allOf`, `anyOf` or `oneOf`; a keyword such as `type`, `properties` or `items` that moved from a schema into one of them, or out of it; any change inside `not`, `if`/`then`/`else`, `propertyNames`, `contains`, `prefixItems`, `dependent*`, `unevaluated*`, or in a keyword not listed here | unknown |
| JS903 | `exclusiveMinimum` or `exclusiveMaximum` written as a boolean (draft 4), when it or its limit changed | unknown |
| JS901 | a `$ref` that cannot be resolved inside the repository, when its text changed | unknown |
| JS902 | a file that cannot be parsed | unknown |

**One convention to know.** Adding an optional property is `safe`. In a schema that allows extra properties, data that already carried an undeclared property with that name and another type would now be rejected. Schemas are almost never read that way, and flagging every new field would make the tool useless, so it is not reported.

The same rules apply inside `properties`, `items` and a schema-valued `additionalProperties`. Local and relative-file `$ref`s are resolved in their own revision, so a change in a shared definition is reported where it is used. Moving an identical schema behind a `$ref` is safe.

## dbt (property YAML only: no dbt install, no manifest, no warehouse)

| Rule | Change | Class |
|---|---|---|
| DBT001 | model removed from YAML and no `.sql` or `.py` file with its name remains | breaking |
| DBT002 | model removed from YAML but its file remains (no longer described) | warning |
| DBT003 | column removed, contract enforced in the old revision | breaking |
| DBT004 | column removed, contract not enforced (YAML is only documentation there) | warning |
| DBT005 | `data_type` changed, contract enforced in the old revision | breaking |
| DBT006 | `data_type` changed, contract not enforced | warning |
| DBT007 | contract enforcement turned off (readers lose a guarantee; dbt also treats it as breaking) | breaking |
| DBT008 | `not_null` or `unique` removed (as `tests`, `data_tests` or `constraints`) | warning |
| DBT009 | `accepted_values` values added, or the check removed | warning |
| DBT010 | `accepted_values` values removed | safe |
| DBT011 | model or column added, contract turned on, description changed, `meta` or `tags` changed | safe |
| DBT012 | a test or constraint added | safe |
| DBT013 | `alias`, `schema` or `database` changed (readers query the old name) | breaking |
| DBT014 | `enabled` set to false | breaking |
| DBT015 | `access` narrowed (`public` to `protected` or `private`, `protected` to `private`) | breaking |
| DBT016 | any other test or constraint removed or weakened (`relationships`, `check`, a custom test) | warning |
| DBT018 | `materialized` changed to `ephemeral` (the table or view is no longer built) | breaking |
| DBT017 | `materialized` changed to anything else, `docs`, `group`, `persist_docs`, indexes, clustering, partitioning or hooks changed; `access` widened; `enabled` set to true | safe |
| DBT901 | any other key changed on a model or a column that exists in both revisions | unknown |
| DBT900 | a model with `versions:` whose `versions` block changed | unknown |
| DBT902 | YAML that cannot be parsed | unknown |

Contract enforcement is read from the model's own `config.contract.enforced` (or `contract.enforced`). If it is inherited from `dbt_project.yml`, it is NOT seen, and the result says `contract: not stated here` on each DBT004 and DBT006.
