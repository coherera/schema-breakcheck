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
| `annotation` | the keyword is on the list in JS017, or named with `--ignore-keyword`, and validators ignore those | JS017 |
| `not allowed before` | the object did not allow the property at all, and nothing around the object turns that answer around | JS002 |
| `accepts all that was accepted` | the new schema was compared with every schema that judged the property until now and does not reject more, and nothing around the object turns that answer around | JS002 |
| `convention` | the old schema treats the property like every other one that it does not name: see [The convention](#the-convention) | JS002 |
| `documentation` | dbt does not use the text to build or name anything. A tag is more than text to the jobs around dbt: they may select models by tag, and the tool does not see them. In a content model: the system shows the setting to editors and does not use it to store, check or give out content, see the lists under [Content models](#content-models) | DBT011, CM019 |
| `new name` | the model had no file, or the column was not in the YAML, so nobody could rely on it from there. For a content model: the old revision had no type or field under that name, and [nothing stands in the way](#when-something-added-is-new) | DBT011, CM002, CM004 |
| `stricter check` | every check that was there is still there, or one that is as strict in its place | DBT010, DBT012 |
| `same type` | the type is made of plain words and numbers, and only case, spaces or a known second name differ | DBT011 |
| `same relation` | something with the same name is still built, and only how it is built or stored differs | DBT017 |
| `more access` | whoever could query the model still can | DBT017 |

JS020 passes on the proof of the change inside the branch.

## JSON Schema (drafts 7, 2019-09, 2020-12)

Draft 6 is read like draft 7. In the drafts before 6 a schema can be named by `id`, which the tool does not follow. There it reports what breaks and answers `unknown` (JS900) to every other change of the content, never `safe` and never `warning`. This holds when any file that is read is of such a draft, or uses `id` as a keyword and names no known draft: see [References that the tool cannot follow](#references-that-the-tool-cannot-follow). A file that only moved is JS021 in every draft.

**Which draft a file is read by.** The one in its own `$schema`, when that is a string and exactly the address of a draft: `http://` or `https://`, then `json-schema.org/draft-07/schema` (or another draft up to 7), `json-schema.org/draft/2019-09/schema`, `json-schema.org/draft/2020-12/schema` or the same with `next`, each also with `hyper-schema` and with a `#` at the end. Any other `$schema` names a draft the tool does not know, also when it has such an address inside.

- A file that is reached by `$ref` and has no `$schema` is read by the draft of the file the check started from, not by that of the file that refers to it. Other tools do it the other way. So when a file on the way is of draft 7 or older and the first one is not, or the other way round, and any file reached by `$ref` has no `$schema`, every change that does not break is `unknown`.
- When the file the check started from has no `$schema`, or one the tool does not know, it is read like 2019-09 and later, but `id` counts as a possible name. When its `$schema` is one the tool does not know and it has keywords beside a `$ref`, which some drafts ignore, every change that does not break is `unknown`.
- When a file is read by another draft than before, the result is at least `unknown`.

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
| JS017 | `title`, `description`, `examples`, `default`, `$comment`, `deprecated`, `readOnly`/`writeOnly`, `markdownDescription`, or a keyword of an editor that begins with `x-intellij`, `x-taplo` or `x-tombi` changed (editors and generators read these, validators do not). Any other `x-` keyword is JS900: some programs enforce theirs, as the Kubernetes API server does with `x-kubernetes-`. A non-standard keyword named with `--ignore-keyword` (or the Action's `ignore-keywords` input) is also reported as JS017, and the message says it was ignored because you asked for it. Naming a keyword defined by JSON Schema is a usage error | safe |
| JS018 | `patternProperties`. A pattern kept in both revisions is compared like a property. A pattern added is breaking (data under it is now constrained), or a warning when the old `additionalProperties` was `false` (or `unevaluatedProperties` was, with nothing else that evaluates properties) and no declared property and no existing pattern can match the same names. A pattern removed is a warning, or breaking when `additionalProperties` is now `false` or a schema; JS900 is added when the schema uses `unevaluatedProperties` or `unevaluatedItems` | as stated |
| JS019 | `anyOf`: branches only added | warning |
| JS020 | `anyOf` or `allOf` where exactly one branch differs, in the same place, and every change inside it is `safe` or `warning`; `oneOf` where exactly one branch differs, in the same place, and only in JS017 keywords (a branch that accepts more can make data match twice) | the class of those changes |
| JS021 | schema file moved, as git's rename detection sees it. Its content is compared with the new place as well | warning |
| JS900 | any other change inside `allOf`, `anyOf` or `oneOf` (the order of the branches means nothing); a keyword such as `type`, `properties` or `items` that moved from a schema into one of them, or out of it; any change inside `not`, `if`/`then`/`else`, `propertyNames`, `contains`, `prefixItems`, `dependent*`, `unevaluated*`, or in a keyword not listed here. See also the list below | unknown |
| JS903 | `exclusiveMinimum` or `exclusiveMaximum` written as a boolean (draft 4), when it or its limit changed | unknown |
| JS901 | a `$ref` that cannot be resolved inside the repository, when its text changed or only one revision can resolve it; a `$ref` to something in the repository that changed and cannot be read, or whose `$id` several different files have; a `$ref` that matches the name of a file only when case, or the way an accent is written, is ignored, when that file changed | unknown |
| JS902 | a file that cannot be parsed, or a symbolic link that changed and cannot be followed inside the repository | unknown |
| JS904 | a YAML file with something that JSON cannot hold or that YAML readers take in different ways, see [Schema files written in YAML](#schema-files-written-in-yaml); or a file that is a JSON Schema in one revision and a dbt file in the other | unknown |

**JS900 is also reported when**

- a property was added and the tool cannot prove that this is safe. The message says what stands in the way
- a number with more than 15 digits changed, because JavaScript would round it. In YAML this includes numbers written like `0x1F` and `0o17` that are as large
- a definition in `$defs` or `definitions` that nothing in its file uses was removed, or changed in a way that is not `safe`
- `additionalProperties`, `items` or a pattern was removed from a schema that uses `unevaluatedProperties` or `unevaluatedItems`
- two keywords differ and no rule above says something about it
- keywords beside a `$ref` changed in draft 7 or older (the draft ignores them, some validators do not), or overlap with the target in a way that cannot be compared
- a `$dynamicRef` or `$recursiveRef` changed or what it points to did, or it stands inside a keyword that is not analysed (`not`, `if`, a changed `oneOf` and so on) and anything in the file changed that validators read. Only `#` for the whole file is followed elsewhere
- anything changed in the files that were read, and one of them has a reference that the tool cannot follow: see [below](#references-that-the-tool-cannot-follow)
- a file is read by another draft than before
- one place has more than 5000 changes, or the schema is nested too deeply to compare

### The convention

Adding an optional property to an open object is `safe`, although data that already carried an undeclared property with that name and another type is now rejected. Schemas are almost never read that way, and flagging every new field would make the tool useless.

**The convention assumes that nobody sends an undeclared property which the old schema treats exactly like every other property that it does not name.** This is the only data the tool leaves out of account. Exactly:

<!-- convention:start (the tests read the names of the conditions from here) -->
Data that was valid and is now rejected does not count when it has an added property for which all of this is true:

1. **Any value.** The old schema also accepts the data with any other value under that name. (A value that makes two items of an array equal does not count: `uniqueItems` compares whole items, and names no property.)
2. **Any name.** The old schema also accepts the data when the property has any other name that stands nowhere in the schema: every such name, and not only one of them.
3. **Nothing else.** With each of those names instead, the new schema accepts the data as well.

Data can have several added properties, and more than one of them can be rejected. Then they get other names one after the other, the deepest first. Conditions 1 and 2 are asked of each of them in the data in which those before it have their new names, and one that does not meet them keeps its name. Condition 3 is asked of the data in which all that meet them have new names. Data that the new schema accepts when only one of them has a new name does not count either.
<!-- convention:end -->

### What judged it before

A property that is added to `properties`, or an `items` that is added, may have been judged by something else until then. This is what happens when that stays the same.

First, the object itself:

| What the object said about the name | A property is added |
|---|---|
| nothing, or `additionalProperties` or `unevaluatedProperties` that is `true` or `{}` | the next step decides |
| `additionalProperties: false` | `safe` (`not allowed before`), except inside a keyword that can turn the answer around (`not`, `if`, `oneOf`, `contains`), where the next step decides |
| a pattern in `patternProperties` that matches, or else a schema in `additionalProperties` | compared with that schema. What it accepts is all still accepted: `safe`, with the same exception, where it is `unknown`. When that rests on a property added deeper inside, the proof is `convention`. A `format` that is new or differs is JS013 |
| `unevaluatedProperties` with a schema, or `false`, and beside it only keywords that evaluate nothing, or of which the tool knows what they evaluate | the same as `additionalProperties` |
| a pattern that the tool does not run | `unknown`. It does not run a pattern with a repeated group, a back-reference, more than three `*` or `+`, or more than 500 characters, and it does not guess |

Then, for the convention, everything that applies to the object. The tool walks from the root of the old schema to every place where the object can stand, and collects every schema that applies to the same object there, whatever brings it in: a `$ref`, a combinator, `not`, `if`, or the schema of a value around it. The answer is `safe` only when all of this is made of what these two closed lists allow. **Anything else is `unknown`.** The tool does not try to tell a harmless pattern, count or condition from a harmful one.

In every schema that applies to the object, only these keywords may stand:

| Keyword | Why it treats every undeclared property the same |
|---|---|
| `properties` and `required`, when they do not have the added name | they speak about the names they have, and about no other |
| `additionalProperties`, when it is `true` or only has annotations | it allows everything |
| `type` | it looks at the type of the value, and an object stays an object |
| `multipleOf`, `minimum`, `maxLength`, `pattern`, `format` and the others for numbers and strings; `items`, `contains`, `uniqueItems` and the others for arrays | they do not apply to an object |
| `$ref` to something in the repository, `allOf`, `anyOf`, `oneOf` | their answer is made of the answers of schemas that are looked at too |
| `$schema`, `$id`, `$anchor`, `$defs` and so on, the annotations in JS017, and keywords that only editors read, such as `enumDescriptions` | they say nothing about data |

So `patternProperties`, `propertyNames`, `dependentRequired`, `dependentSchemas`, `dependencies`, `unevaluatedProperties`, `minProperties`, `maxProperties`, `not`, `if`, `then`, `else`, `const`, `enum`, a schema in `additionalProperties`, a `$ref` that cannot be resolved and any keyword the tool does not know make the answer `unknown`, also when they do not seem to have to do with the added name. When the changed schema is a branch of `anyOf`, the other branches do not count (see JS002).

Between the root and the object, only `properties`, `patternProperties`, `additionalProperties`, `items`, `prefixItems`, `additionalItems`, `$ref`, `allOf`, `anyOf` and `oneOf` may stand. What applies only to a value around the object, and not to the object, may be any keyword the tool can follow. It can only see the object through a schema that is looked at, or through a `const` or `enum` that says what is in the object (`enum: [{"o": {"note": 5}}]` at the root does so for `o`), or through a `uniqueItems` inside a keyword that can turn the answer around. The last two make the answer `unknown`. A pattern around the object that the tool does not run counts as one that matches. So do a keyword the tool has never heard of, one that does not have the form it should have, a `$dynamicRef` or `$recursiveRef` anywhere the walk gets to, and a schema with more than 400,000 places.

| Keyword that was already there | `items` is added, or changes |
|---|---|
| `unevaluatedItems` with a schema, or `false` | an added `items` is compared with it, or `unknown` when `contains` or one of the keywords above stands beside it, and in draft 7. A removed `items` is `unknown` |
| `contains` | `items` is compared as usual. A property added inside `items` is `unknown` when the `contains` schema names it |
| `prefixItems`, `items` as a list, `additionalItems` | they judge other items than `items` does. Any change to them is `unknown` |

A property that is removed or gets narrower is never `safe`, whatever stands beside it: it is `breaking`, or `unknown` in the places listed under JS900.

Four tests have [ajv](https://ajv.js.org) as the judge: when it accepts data under the old schema and rejects it under the new one, the answer has to be `breaking` or `unknown`, or the convention above has to be the only reason. One runs a table of keywords, alone and in pairs. Another makes random schemas from every keyword of the three drafts, at every depth, and random edits of them. The test suite runs a few thousand of those, and `node test/fuzz/run.mjs --pairs 2000000 --workers 8` runs as many as you like. A test shows mistakes and cannot show that there are none. ajv ignores keywords it does not know, and it is no judge of a few mixes of keywords that it does not handle as the drafts say, which `test/fuzz/run.mjs` lists. The third makes up to three files that refer to each other and to schemas by name, in drafts 4 to 2020-12, with [ajv-draft-04](https://github.com/ajv-validator/ajv-draft-04) for draft 4: `node test/fuzz/names.mjs --pairs 200000 --workers 8`. Many of its files are written in ways that readers take for the same: YAML with aliases and merge keys, other spellings of an address, keys with escapes, an `$id` with another scheme than `https`, a copy of a file. `--with aliases` (or `merge`, `spellings`, `escapes`, `schemes`, `copies`) makes only pairs that have it. The fourth makes repositories in which one reference can mean several files, and asks ajv once for each reader: `node test/fuzz/readers.mjs --pairs 200000 --workers 4`.

The same rules apply inside `properties`, `items` and a schema-valued `additionalProperties`. Moving an identical schema behind a `$ref` is safe.

**`$ref`.** Every `$ref` whose target is in the repository is resolved, each in its own revision, so a change in a shared definition is reported where it is used. The target may be JSON or YAML, may lie outside the globs, and may be named by a relative path, a path from the top of the repository, or a URL that is the same as the `$id` of a file: see [When two addresses are the same](#when-two-addresses-are-the-same). Files searched for an `$id` are `.json`, `.yml`, `.yaml`, `.jsonschema` and `.schema` files up to 20 MB, files that match the schema globs, and files without a dot in their name up to 1 MB (JSON only, and only when the repository has at most 2000 of them). What a file has in it is always decided by the parser, so a key or a URL that is written with escapes (`"$\u0069d"`) or, in YAML, as an alias counts like any other. An `$id` in any other file is not found, and a reference to it counts as external. The top of a file can also be found by its `id`. A reference to anything outside the repository is not fetched. While its text stays the same, nothing is reported about it, and **its content is not checked**. A property that is added to an object which such a reference also applies to is `unknown`. A schema outside the repository that refers to one of yours is not seen: it may say something about an added property too.

**The same text in two places.** A YAML alias puts one schema in several places. What it means depends on the place: the file, the base URL that the `$id`s around it make, the schema that `#/...` starts from, and the draft. The tool compares it once for each place where one of these differs, and never takes the answer of one for another. Where all of them are the same, the text means the same, and one answer serves for all. When one schema stands in more than 32 places with different meanings, as in aliases that go round in a circle, every change that does not break is `unknown`. Keywords beside a `$ref` belong to the schema that they are written in: `#/...` in them starts there.

Files that are copies of each other are the other case. When several files have the same text and the same `$id`, a reference to that `$id` can mean each of them, and the tool follows one. It compares what every reference in the others leads to, from where they are. When all of that is the same, as in two folders that are copies, one stands for all. When it is not, such as a `c.json` next to one of them that differs from the `c.json` next to the other, every change that does not break is `unknown`. The same holds for a schema with a name that two files have in them with the same text.

### References that the tool cannot follow

A reference can lead into a file that the tool read, to a place that it does not find there. Then it does not know everything that judges the data. **Every change in the files that were read together is then `breaking` or `unknown`**: in the file the check started from and in every file that a `$ref` leads to, and also when the change is in another of these files than the reference. While nothing in them changes, nothing is reported. The message names the reference.

The tool finds a schema by a JSON pointer, by the path or the URL of its file, and by an `$id`, `$anchor` or `$dynamicAnchor` that stands where a schema can stand. It does not find it, or cannot be sure that it is the one, when

- the reference is a name such as `#item`, or a pointer, and nothing in the file has it. The file does not have to be the one with the reference: `b.json#item` leads into `b.json`
- the name stands inside an annotation such as `x-taplo`, `default` or `readOnly`, or in a keyword the tool does not analyse. Validators do not agree on whether such a name counts
- the name is an `id`, in a draft before 6 or where no known draft is named
- two places have the name, or two files that were read have it and differ there, or a reference is a URL that several files have as their `$id` and they differ, in their text or in what their references lead to
- another reader would take another file, and the two differ: see [below](#a-reference-that-can-mean-several-files)
- the reference leads to nothing, and something in the repository has an address that may be the same: see [below](#when-two-addresses-are-the-same)
- an `$id` beside a `$ref`, inside an annotation, or an `id`, may change which file a relative reference means
- a relative `$id` further down in a schema, such as `sub/x.json`, makes `b.json` mean `sub/b.json`, and both are there. The tool follows the one next to the file
- the reference has no single address: see [below](#when-two-addresses-are-the-same)
- a `$dynamicRef` or `$recursiveRef` can end at an anchor in a part that nothing else refers to

#### A reference that can mean several files

The tool follows one file, and what breaks there is `breaking`. When one of these is another file that says something else, every change that does not break is `unknown`, also a change in that other file:

- each of several files that have the address as their `$id`, at the top or on a schema inside, and differ, also when one of them, or a file without an `$id`, is next to the schema
- the file whose path is the address, when another file, or a schema in the same file, has that address as its `$id`
- the file that is meant when a relative `$id` at the top of a file is taken for its whole name, and does not start from the folder of the file. Some validators do that. With `"$id": "a.json"` in `in/a.json`, the reference `lib/b.json` is `in/lib/b.json` for one reader, and for the other it is the file `lib/b.json`, or whatever has `"$id": "lib/b.json"`, a whole file or a schema inside one

A reader of the last kind cannot have two files with one name. So when the file next to the schema is the one that is followed, and its `$id` is the very name that is looked for, no other file counts for that reader. Folders for versions, such as `v1/` and `v2/` that both have a `b.json` with `"$id": "b.json"`, are no reason for doubt.

**A file next to the schema counts only when nothing has the address.** A relative reference is first resolved against the `$id` around it. When one file in the repository, or a schema in the same file, has the address that comes out as its `$id`, and that is not the address of a path in the repository, that is the target, as it is for ajv. A file next to the schema with the name in the reference is then not looked at, and nothing is reported when it changes, although a reader that ignores `$id` and goes by paths would take that file. The same holds for another file in which something has an `$id` that a schema in the same file has too: nothing is reported when it changes, appears or goes away, although a validator that loads both files may take either. That is not so when the address is a place in the repository, not a full URL, and the reference, or an `$id` in the file that stands where a schema can stand, starts with a `/`: `/b.json` and `b.json` are then two names for some validators. Below a full URL they lead to the same URL, or to two different ones, for every validator. All of this is about a schema that names its draft with `$schema`. When the schema that holds the reference names none, the draft is not known, and a change in one of these files can be `unknown` instead.

Names are looked for in the files that are read, and in the files that are searched for an `$id` (see above). In those, an `id` that is not at the top counts only when the file names a known draft, or has `properties`, `definitions` or `$defs` at the top, because other data has an `id` too. A reference that has its target in none of these files leaves the repository, and is treated as described under `$ref`.

### When two addresses are the same

References, `$id`s and the paths of files are compared as addresses and not as text. Each is first resolved against the base URL of its place by [RFC 3986, section 5.2](https://www.rfc-editor.org/rfc/rfc3986#section-5.2), and then written in the normal form of [section 6.2](https://www.rfc-editor.org/rfc/rfc3986#section-6.2). This is the same for every scheme: `address` in a schema with the `$id` `urn:acme:schemas/customer` is `urn:acme:schemas/address`. In `urn:acme:customer` it is `urn:address`, because there is no `/` before which something could stay.

| Two addresses | Example | The tool |
|---|---|---|
| are the same when they differ only in: letters, digits and `-._~` that are percent-encoded, or other characters that have to be and are not; the case of the digits after `%`; `.` and `..` in the path; the case of the scheme and the host; the default port of the scheme; no path instead of `/`; an empty fragment | `https://ex.com/%7Eu/b.json` and `HTTPS://EX.com:443/x/../~u/b.json` | follows the reference |
| may be the same when they differ only in: upper and lower case anywhere else; any other character that is percent-encoded in one of them, such as `@` or `/`; `http`, `https` or no scheme before the host; an empty query; a dot after the host; the way an accent is written | `http://ex.com/B.json` and `https://ex.com/b.json` | every change that does not break is `unknown`, in all files read together with this one |
| may be the same: a relative reference that leads to no file, and the relative `$id` at the top of a file in another folder, when both are written the same. Some validators take such an `$id` for the whole name. When the reference does lead to a file, see [above](#a-reference-that-can-mean-several-files) | `b.json` in `x/` and `"$id": "b.json"` in `y/` | the same |
| may be the same: a reference to nothing, and any name in a file in which one schema has more than 32 addresses | | the same |
| may be the same: a reference that has no single address, and every file that is searched for an `$id` (see `$ref` above). It has none when it is not a well-formed reference (a backslash, a control character, a space at either end, a `%` without two digits, `1a:b`, a port that is no number), or when RFC 3986 and the [URL standard](https://url.spec.whatwg.org/) that browsers and Node.js use make two addresses of it, or when it ends in an empty name, or has one and also dots to remove (`a//`, `a//b/../c`), which readers treat in different ways. The same holds for a reference that starts from such an `$id`, or from one that ends in `/.` or `/..` | `https:b.json`, `x\b.json`, `urn:x/../b.json`, `https://0x7f.1/b.json` | the same, and also when any other of those files changed |
| may be the same: a relative path that climbs out of the repository, and the file that it would be at the top | `../../b.json` in `x/` and `b.json` | the same |
| are two addresses in every other case | `https://ex.com/b?v=1` and `https://ex.com/b?v=2` | treats the reference as one that leaves the repository |

In the path of a file no character has a meaning of its own, so `b%40c.json` is `b@c.json`, and a query after it may be meant for that file. The second to fourth rows, and the sixth, count only for a reference that leads to nothing by the first.

### Schema files written in YAML

A `*.schema.yaml` or `*.schema.yml` file, and a YAML file that `--schemas` matches, is compared like a JSON file: the same rules, the same classes, the same exit code. Which files are read as YAML goes by their name, `.yaml` or `.yml`. A `config/schema/*.schema.yml` file in which every entry is one of Drupal's own types is not a JSON Schema and is left out, unless `--schemas` matches it.

- **dbt files stay dbt files.** A file with a top-level `models:` in a dbt project is compared by the DBT rules. Below a dbt project, a file with no other top-level keys than those of dbt property files (`version`, `sources`, `seeds`, `snapshots`, `macros`, `exposures`, `metrics`, `semantic_models`, `analyses`, `groups`, `saved_queries`, `unit_tests`) is not read. When such a file has the name of a schema file and changed, a note says how many there are. `dbt_project.yml` is never a schema.
- **A file that cannot be read** is JS902 when its text changed: no YAML, more than one document, a key twice, an empty file, more aliases than the parser expands, or an alias inside its own anchor.
- **JS904** is reported when a file, or a YAML file that its `$ref` leads to, holds one of these, and either that file or what the tool found changed: a date or time without quotes; `yes`, `no`, `on`, `off` without quotes, and `true`, `false`, `null` in capitals that YAML does not name, such as `tRue`; `y` or `n` without quotes as a value; a number that YAML 1.1 and 1.2 do not both read as JSON would (`012`, `1_000`, `1,000`, `1:30`, `0x1F`, `+1`, `.5`, `1e3`, `.inf`, `.nan`); text that starts with `:`; a key that is not text, such as `200:`; a tag of its own, such as `!Ref` or `!!binary`; a merge key `<<`; a `%YAML` directive; or the characters U+0085, U+2028 and U+2029.
- Beside JS904, what is `breaking` or a `warning` is still listed, as the tool's own reading of the file has it. **Nothing is `safe` there.**
- `y` and `n` as keys are read as text, as most readers do. A key that gains or loses quotes there is JS904, also in a YAML file that a `$ref` leads to.

**What is not seen.** A YAML file that has another name, and that `--schemas` does not match, is read only as the target of a `$ref`. A `$schema` inside it does not change that. A file that cannot be parsed and has the same text in both revisions is listed as skipped, also when the target of a `$ref` in it changed.

**Symbolic links.** A link to a file or a folder in the repository is followed, and what it leads to is compared, for schemas and for dbt files. A relative `$ref` in a linked schema is looked up next to the link and next to the file. A link that leads out of the repository, into a submodule or nowhere is listed as skipped, and is JS902 or DBT902 when it changed.

## Content models

Strapi, WordPress Advanced Custom Fields (ACF) and Drupal configuration. Only `check` reads them.

**Whose point of view.** Editors write content into a model and applications read it, so a change is `breaking` when saved content no longer fits or a reader loses what it had.

**Which files.** A file is taken by its place and then by its content. A file with a `$schema` of json-schema.org is never taken. One that is nested more than 200 levels deep is not read (CM902).

| System | Place | Content |
|---|---|---|
| Strapi 4 and 5 | `src/api/*/content-types/*/schema.json`, `src/extensions/*/content-types/*/schema.json` | an `attributes` object |
| | `src/components/*/*.json` | an `attributes` object, and `info` or `collectionName` |
| ACF | `acf-json/*.json` | a `key` that begins with `group_` and a list of `fields`, or a list of such groups |
| Drupal | `field.storage.*.yml`, `field.field.*.yml`, `node.type.*.yml`, `media.type.*.yml`, `block_content.type.*.yml`, `paragraphs.paragraphs_type.*.yml`, `taxonomy.vocabulary.*.yml` | the keys that Drupal writes in such a file |

Not taken: anything inside `node_modules`, `target`, `dbt_packages` or `dist`; ACF and Drupal files inside `vendor`, `contrib` or `core/modules`, `core/profiles`, `core/themes` and `core/recipes`; Drupal translations (`language/<code>/`).

A type, field group or vocabulary is known by its id, not by its path. When two folders have the same id, they are compared folder by folder. One that moved to another app, theme, module or folder is compared, and the move is CM900.

| Rule | Change | Class |
|---|---|---|
| CM001 | content type, component, field group, vocabulary, or media, block or paragraph type removed | breaking |
| CM002 | one of those added, with the proof `new name` | safe |
| CM003 | field, layout or Drupal field storage removed; a Strapi field made `private`; an ACF group no longer in the REST API | breaking |
| CM004 | field or Drupal storage added, not required, with the proof `new name` | safe |
| CM005 | ACF field renamed: the same `key` under another name | breaking |
| CM006 | type changed, and it is not CM007 or CM008 | breaking |
| CM007 | type changed to one that takes all the old one took: Strapi `email`, `uid`, `enumeration` to `string` or `text`, `string` to `text`, `integer` to `float`; ACF `email`, `url` to `text` or `textarea`, `text` to `textarea` | warning |
| CM008 | ACF `select`, `radio` and `button_group` swapped, with one value. The stored value is the same, and editors and some APIs behave differently | warning |
| CM009 | allowed value removed, or a list put on a field that took any value | breaking |
| CM010 | allowed value added, or the list taken away; an ACF layout added | warning |
| CM011 | optional to required; a new required field; an ACF field or group added to content that is there already, with a required field directly in it or in its groups (a new field group that is only for blocks that had none is CM900 instead); ACF `allow_null` turned off | breaking |
| CM012 | required to optional; `allow_null` turned on | warning |
| CM013 | one value to many, or back: Strapi `repeatable`, `multiple`, the kind of a relation, `kind`; ACF `multiple`, taxonomy `field_type`; Drupal `cardinality` | breaking |
| CM014 | the target of a relation, component or reference changed | breaking |
| CM015 | limit added or tightened; `pattern` or `step` added or changed; `unique` turned on | breaking |
| CM016 | limit loosened or removed | warning |
| CM017 | Strapi `singularName` or `pluralName` changed. The address of the API is built from them | breaking |
| CM018 | ACF `return_format` or `new_lines` changed, so readers get the value in another form | breaking |
| CM019 | only settings that editors see changed, with the proof `documentation` | safe |
| CM020 | default changed: Strapi `default`, ACF and Drupal `default_value`; another first choice in an ACF `select`, `radio` or `button_group` with one value, no `default_value` and no `allow_null` | warning |
| CM021 | label changed where readers may get it: of an ACF choice with the `return_format` `label` or `array`, of a Drupal field, type or vocabulary, and of Drupal `allowed_values` | warning |
| CM022 | a Strapi field no longer `private`, or an ACF group now in the REST API | warning |
| CM900 | any other change, and anything added that cannot be proven new. The message names the keys | unknown |
| CM901 | type changed and one of the two is not a type of the system itself, such as a plugin type or a Strapi `customField` | unknown |
| CM902 | a file that cannot be read in the place of a content model, or one that no longer looks like one; a symbolic link that changed | unknown |

**Every key has an answer.** A key of a type or field that changed and that no rule above speaks about is CM900, or CM019 when it is on this list:

- Strapi: `description`, `configurable`, `info.displayName`, `info.description`, `info.icon`.
- ACF: `label`, `title`, `instructions`, `description`, `placeholder`, `prepend`, `append`, `wrapper`, `aria-label`, `collapsed`, `ui`, `ui_on_text`, `ui_off_text`, `layout` except on a clone field, `display` of a layout, `button_label`, `display_format`, `first_day`, `toolbar`, `media_upload`, `tabs`, `delay`, `rows`, `preview_size`, `message`, `rows_per_page`, `ajax`, `elements`, `multi_expand`, `open`, `placement`, `toggle`, `custom_choice_button_text`, `menu_order`, `position`, `style`, `label_placement`, `instruction_placement`, `hide_on_screen`, `display_title`, and the labels of `choices` where readers get the stored value.
- Drupal: `description`, `help`, `weight`.

The `title` of an ACF group is CM900 where WPGraphQL makes a name from it: `show_in_graphql` is on and there is no `graphql_field_name`.

A label is safe in the sense of the JSON Schema `title`: the tool does not judge what the words mean.

**Drupal YAML** is read as YAML 1.2. When a file has something that other YAML readers take in another way, as listed under [Schema files written in YAML](#schema-files-written-in-yaml), such as a date without quotes, a change to it is also CM900 and nothing in that file is `safe`.

**Not compared.** `modified`, `local`, `local_file` and `parent_repeater` in ACF, `_core` and the order of `dependencies` in Drupal, ACF `tab`, `accordion` and `message` fields, and the order of keys and of fields, but for two Strapi relations of a type with itself that both have `inversedBy` (CM900). The order of ACF choices counts only for the default, and cannot be seen when the values are whole numbers. In ACF an empty value is the same as a missing key, `0` is `false` for `required`, `allow_null`, `multiple`, `show_in_rest` and `pagination`, and `0` is "no limit" except on number and range fields.

### When something added is new

CM002 and CM004 need the proof `new name`, which is about the files in the repository: a field or type that only exists in a database or in code is not seen. The answer is CM900 when any of these holds.

- A content model of the old revision cannot be read or followed.
- The field, or a layout in it, has a `min` number of entries.
- Strapi: the file is in `src/extensions`, where it takes the place of a plugin's own; another attribute differs only in case, `_` or `-`; the API name or table was in use; it is a name that Strapi or a plugin that comes with it keeps for itself, such as `id`, `locale` or `users`; another table begins with the name of this one, so that one of them may be the table of a relation.
- ACF: a value is saved already under the name (`group_field`, `repeater_0_field`), in capitals or not; the name begins with `_`; a key was in use; a `clone` field copies the group or a field around the new one, or may save a value under its name; the new one is or holds a `clone` field.
- Drupal: the name of a field storage does not begin with `field_`, or is longer than 32 characters. `body` and `comment` are fine.
- Any: another folder had the same id.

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
| DBT021 | contract turned on. From then on dbt builds the columns in the order of the YAML, which may differ from the order of the SQL, and it can round a `numeric` whose type states no precision. The tool does not read the SQL, so it cannot rule this out | warning |
| DBT010 | `accepted_values` values removed, and nothing else about the check got weaker | safe |
| DBT011 | model or column added; a model that had a file is now described; description, `meta` or `tags` changed; `data_type` stated for the first time without an enforced contract, or respelled (case, spaces, `int`/`integer`, `bool`/`boolean`, `decimal`/`numeric`) when it is made of plain words and numbers | safe |
| DBT012 | a test or constraint added, or made to apply in full | safe |
| DBT013 | `alias`, `schema` or `database` changed (readers query the old name). On a model with `versions:`, `alias` counts when a version has none of its own: see [below](#dbt-models-with-versions) | breaking |
| DBT014 | `enabled` set to false | breaking |
| DBT015 | `access` narrowed (`public` to `protected` or `private`, `protected` to `private`; `protected` when not stated) | breaking |
| DBT016 | any other test or constraint removed or weakened (`relationships`, `check`, a custom test) | warning |
| DBT018 | `materialized` changed to `ephemeral` (the table or view is no longer built) | breaking |
| DBT017 | `materialized` under `config` changed to `table`, `view`, `incremental`, `materialized_view`, `dynamic_table` or `streaming_table`; `docs`, `persist_docs`, indexes or clustering changed; `access` widened; `enabled` set to true or no longer false; `group` changed while the YAML of the model states `access: public` or `protected` | safe |
| DBT019 | a key of `dbt_project.yml` changed, or that file was added above, or removed from above, models that are described in both revisions. The changed keys are named. Which models they reach is not worked out. Left out are only keys that have nothing to do with how a model is built, named or tested: `version`, `config-version`, `require-dbt-version`, the paths of anything but models and macros, `clean-targets`, and the sections for seeds, snapshots, sources, exposures, metrics, semantic models, saved queries and unit tests. Also reported on a model whose file moved to a folder for which `models` in that file has other settings, unless they are only tags, docs, meta, indexes, clustering or a `materialized` from the list in DBT017 | unknown |
| DBT020 | `group` changed on a model whose `access` is `private` in both revisions (the models of its old group can no longer use it) | breaking |
| DBT901 | any other key changed on a model or a column that exists in both revisions, and any change the tool has no proof for. This includes hooks (they run any SQL), partitioning (queries can depend on it), `materialized` removed or set to an expression or to a materialization that is not listed in DBT017, a contract that goes between not stated and stated as not enforced or that an expression now decides, a constraint of another type than dbt names, and settings of a test such as `name` or `store_failures`. Also `group` changed on a model whose YAML does not state `access`, and the order of the columns when a contract is or may be enforced, or a column added before one that was there when it is enforced, because dbt then builds them in that order. Also a setting that went between not stated and `null`, and a contract that went between not stated and `{}` or `null`: see Defaults. And on a model with `versions:`, an `alias` that no version uses or whose effect depends on a macro, and `group` when a version states its own `access` | unknown |
| DBT900 | a model with `versions:` whose `versions` block or `latest_version` changed, or whose columns changed their names, types or order while a version states a contract or, under an enforced contract, columns of its own | unknown |
| DBT902 | YAML that cannot be parsed, a symbolic link that changed and cannot be followed inside the repository, `models` that is not a list of named entries, or a model that is described more than once and changed | unknown |

Contract enforcement is read from the model's own `config.contract.enforced` (or `contract.enforced`). If it is inherited from `dbt_project.yml`, it is NOT seen, and the result says `contract: not stated here` on each DBT004 and DBT006. Only the order of the columns is looked at then: when `models` in that file has a `contract`, or the file cannot be seen, another order and a column that is added before one that was there are DBT901.

On a model, write `contract`, not `+contract`. dbt's documentation says that [the `+` prefix does not apply to `config` in a `.yml` file](https://docs.getdbt.com/reference/resource-configs/plus-prefix), so `config: {+contract: {enforced: true}}` on a model is read as a contract that is not stated, and a change to that key is DBT901.

A model file is a `.sql` or `.py` file under the `model-paths` of its `dbt_project.yml` (`source-paths`, its old name, when only that is stated; `models` when neither is). A script with the same name elsewhere is not one.

**A model that gets its first YAML.** When its `.sql` or `.py` file was there before, what the YAML says is compared with a model that says nothing, so `enabled: false` in it is DBT014. When there was no file, the model is new.

**Defaults.** `alias` equal to the name of a model without versions, `access: protected`, `enabled: true` and `severity: error` mean the same as saying nothing, unless `dbt_project.yml` says something else. When the tool finds the setting there, or cannot see that file, it is DBT901 when one of them is removed, and when one is added that could take something away.

`null` is not the same as saying nothing. dbt takes `alias: null` for a setting, so that what `dbt_project.yml` says no longer counts, and its documentation does not say so for each key. So a setting that goes between not stated, or its default, and `null` is DBT901, whatever `dbt_project.yml` says. Only `enabled: true` in the place of `null` is no change: it takes nothing away. For a setting of a test, this counts when `dbt_project.yml` has it or cannot be seen. `description`, `columns`, `tests`, `constraints`, `versions`, `latest_version`, `meta`, `tags` and the settings about storage in DBT017 that are `null` are the same as nothing.

<a id="dbt-models-with-versions"></a>**A model with versions.** Without an alias, dbt builds a version as `<name>_v<v>`, and not under the name of the model ([versions](https://docs.getdbt.com/reference/resource-properties/versions#alias)). An `alias` under the `config` of the model reaches every version that has none of its own. So one that is added or removed there gives such a version another name, also when it is the name of the model, and is DBT013. It is DBT901 when it is the name that a version has without it, because a macro (`generate_alias_name`) can make another one; when every version has an alias of its own; and when the versions cannot be read. The tool does not work out what else a version takes from the model or states itself.

**What is not seen.** The tool reads YAML and the names of files. SQL, macros and the jobs that run dbt can read `tags`, `meta` and every other setting, and it does not see what they do with them.

Settings are read from the top level of a model and from its `config`. dbt reads only some of them at the top level, so moving any but `access`, `docs`, `meta` and `tags` into or out of `config` is DBT901. Settings in a `config()` block inside a `.sql` file are not seen. What a model inherits from `dbt_project.yml` is not worked out either; a change there is DBT019.

A test has a small model of what dbt builds as the judge, written from its documentation and compared with dbt 1.12: when a relation, a column of an enforced contract or an access that readers had is gone, the answer has to be `breaking` or `unknown`. `node test/fuzz/dbt.mjs --pairs 200000 --workers 8` runs it on random models with versions and without, with an alias and without, and with settings in `dbt_project.yml`. A change with which dbt stops with an error is left out, and so is a warning that rests on a contract that only `dbt_project.yml` states.
