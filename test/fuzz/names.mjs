/*
 * node test/fuzz/names.mjs [--tool dist] [--pairs 100000] [--seed 1] [--workers 1] [--show 5]
 *
 * Random pairs of repositories with up to three schema files that refer to each other and to schemas by name: `id`,
 * `$id`, `$anchor`, a file name or a URL. The named schemas stand in definitions, in annotations and inside each other,
 * in every file. ajv and ajv-draft-04 are the judges. A pair is wrong when the tool calls it safe or a warning, or says
 * nothing about it, and data that was valid is now rejected, unless the convention in docs/RULES.md is the only reason.
 */
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ajv } from 'ajv';
import Ajv04 from 'ajv-draft-04';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { byConvention, conditions } from './convention.mjs';
import { Generator, random } from './generate.mjs';

const DRAFTS = {
  4: 'http://json-schema.org/draft-04/schema#',
  6: 'http://json-schema.org/draft-06/schema#',
  7: 'http://json-schema.org/draft-07/schema#',
  '2019-09': 'https://json-schema.org/draft/2019-09/schema',
  '2020-12': 'https://json-schema.org/draft/2020-12/schema',
};
// Not among the names that convention.mjs makes up.
const PROPS = ['id', 'note', 'kind', 'tag'];
const NAMES = ['one', 'two', 'three'];
const FILES = ['a.json', 'b.json', 'sub/c.json'];
const ANNOTATIONS = ['x-taplo', 'x-tombi-more', 'readOnly', 'deprecated', 'examples', 'markdownDescription', '$comment'];
const PART = 10_000;
const PAIRS_OF_ONE = 5;
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const copy = (v) => JSON.parse(JSON.stringify(v));

class Maker {
  constructor(r) {
    this.r = r;
    this.draft = r.pick(Object.keys(DRAFTS));
    this.idKey = this.draft === '4' ? 'id' : '$id';
    this.files = FILES.slice(0, r.weighted([[2, 1], [5, 2], [3, 3]]));
  }

  leaf() { return this.r.pick([{ type: 'string' }, { type: 'integer' }, { type: ['string', 'integer'] }, { maxLength: 3 }, { minimum: 2 }, { enum: ['x', 5] }, {}]); }

  /** What a name is written as, and what a reference to it is. */
  naming(name) {
    const { r } = this;
    if (['2019-09', '2020-12'].includes(this.draft) && r.chance(0.6)) return { $anchor: name };
    return { [this.idKey]: r.weighted([[5, `#${name}`], [3, `${name}.json`], [1, `https://names.example/${name}`], [1, `sub/${name}.json`]]) };
  }

  ref(file) {
    const { r } = this;
    const name = r.pick(NAMES);
    const to = r.pick(this.files);
    const path = to === file ? '' : file.startsWith('sub/') ? (to.startsWith('sub/') ? to.slice(4) : `../${to}`) : to;
    return r.weighted([
      [6, `#${name}`], [3, `${name}.json`], [1, `https://names.example/${name}`], [2, `${path}#${name}`], [8, path || '#'],
      [3, `${path}#/definitions/${name}`], [1, `${path}#/${r.pick(ANNOTATIONS)}`], [1, `sub/${name}.json`],
    ]);
  }

  schema(file, depth) {
    const { r } = this;
    if (depth <= 0 || r.chance(0.25)) return this.leaf();
    if (r.chance(0.45)) return { $ref: this.ref(file) };
    const out = { properties: Object.fromEntries(r.some(PROPS, 1 + r.int(2)).map((p) => [p, this.schema(file, depth - 1)])) };
    if (r.chance(0.15)) out.required = [r.pick(PROPS)];
    if (r.chance(0.12)) out.additionalProperties = r.chance(0.5) ? false : this.leaf();
    if (r.chance(0.1)) out[r.pick(['allOf', 'anyOf'])] = [this.schema(file, depth - 1)];
    if (r.chance(0.05)) out.not = { required: [r.pick(PROPS)], properties: { note: { $ref: this.ref(file) } } };
    // Names inside a named schema start from its address.
    if (r.chance(0.06)) out.definitions = this.definitions(file, 1);
    return out;
  }

  definitions(file, depth) {
    return Object.fromEntries(this.r.some(NAMES, 1 + this.r.int(2)).map((n) => [n, { ...(this.r.chance(0.7) ? this.naming(n) : {}), ...this.schema(file, depth) }]));
  }

  file(file) {
    const { r } = this;
    const out = { ...(file === FILES[0] || r.chance(0.4) ? { $schema: DRAFTS[this.draft] } : {}), properties: { [r.pick(PROPS)]: { $ref: this.ref(file) }, [r.pick(PROPS)]: this.schema(file, 2) } };
    if (r.chance(0.1)) out[this.idKey] = r.pick(['https://names.example/root', 'https://names.example/sub/root.json']);
    if (r.chance(0.7)) out.definitions = this.definitions(file, 2);
    for (const k of r.some(ANNOTATIONS, r.weighted([[3, 0], [5, 1], [2, 2]]))) {
      const s = { ...(r.chance(0.8) ? this.naming(r.pick(NAMES)) : {}), ...this.schema(file, 2) };
      out[k] = r.chance(0.75) ? s : { deep: s };
    }
    return out;
  }

  all() { return Object.fromEntries(this.files.map((f) => [f, this.file(f)])); }

  /** Changes one or two places in any file. Returns the names of the properties that may be new, and where the changes are. */
  edit(old) {
    const { r } = this;
    const now = copy(old);
    const where = new Set();
    for (let i = r.weighted([[4, 1], [1, 2]]); i > 0; i--) {
      const file = r.pick([...this.files, ...this.files.slice(1)]);
      const spots = [];
      const visit = (v, at) => {
        if (Array.isArray(v)) v.forEach((x) => visit(x, at));
        if (!isObj(v)) return;
        spots.push({ v, at });
        for (const [k, x] of Object.entries(v)) if (!['type', 'enum', 'required'].includes(k)) visit(x, ANNOTATIONS.includes(k) && v === now[file] ? 'annotation' : at);
      };
      visit(now[file], 'schema');
      const refers = spots.filter(({ v }) => typeof v.$ref === 'string');
      const names = spots.filter(({ v }) => typeof v[this.idKey] === 'string' || typeof v.$anchor === 'string');
      const leaves = spots.filter(({ v }) => ['type', 'maxLength', 'minimum', 'enum'].some((k) => Object.hasOwn(v, k) && !isObj(v[k])));
      const objects = spots.filter(({ v }) => isObj(v.properties));
      const [spot, change] = r.weighted([
        [8, [r.pick(leaves), (v) => { for (const k of ['type', 'maxLength', 'minimum', 'enum']) delete v[k]; Object.assign(v, this.leaf()); }]],
        [2, [r.pick(names), (v) => { const { [this.idKey]: _, $anchor: __, ...rest } = v; for (const k of Object.keys(v)) delete v[k]; Object.assign(v, this.naming(r.pick(NAMES)), rest); }]],
        [2, [r.pick(refers), (v) => { v.$ref = this.ref(file); }]],
        [2, [r.pick(objects), (v) => { v.properties[r.pick(PROPS)] = this.schema(file, 1); }]],
        [1, [r.pick(objects), (v) => { delete v.required; }]],
        [1, [{ v: now[file], at: 'schema' }, (v) => { v.title = 'new'; }]],
      ]);
      if (!spot) continue;
      change(spot.v);
      where.add(`${file === FILES[0] ? 'the root file' : 'a file reached by $ref'}, ${spot.at === 'annotation' ? 'in an annotation' : 'elsewhere'}`);
    }
    // Behind a reference or a name that is new or another one, every property can be new.
    const links = (v) => JSON.stringify(v).match(/"(\$ref|\$?id|\$anchor)":"[^"]*"/g)?.join();
    const g = new Generator(random(1), '2020-12');
    // `grown` takes `examples` for data. Here it holds schemas that a reference can lead to, as the other annotations do.
    const all = ({ examples, ...rest }) => ({ ...rest, ...(examples === undefined ? {} : { 'x-examples': examples }) });
    const added = links(now) === links(old) ? [...new Set(this.files.flatMap((f) => g.grown({ properties: { f: all(old[f]) } }, { properties: { f: all(now[f]) } })))] : PROPS;
    return { now, added, where: [...where] };
  }

  data(depth = 3) {
    const { r } = this;
    if (depth === 0 || r.chance(0.2)) return r.pick(['x', 'a long text', 5, 0, true]);
    return Object.fromEntries(PROPS.filter(() => r.chance(0.6)).map((p) => [p, this.data(depth - 1)]));
  }
}

/**
 * ajv takes a short cut through a pointer to a schema with nothing but a `$ref` to another file, and then reads `#` in that
 * file as the file the pointer is in. A keyword beside the `$ref` that accepts everything keeps it off that way.
 */
function noShortCut(schema) {
  return JSON.parse(JSON.stringify(schema), (_, v) => (isObj(v) && typeof v.$ref === 'string' ? { ...v, minLength: 0 } : v));
}

export function judges() {
  const options = { strict: false, validateFormats: false, logger: false, ownProperties: true, validateSchema: false };
  const six = new Ajv(options);
  six.addMetaSchema(createRequire(import.meta.url)('ajv/dist/refs/json-schema-draft-06.json'));
  const ajv = { 4: new Ajv04.default(options), 6: six, 7: new Ajv(options), '2019-09': new Ajv2019(options), '2020-12': new Ajv2020(options) };
  /** Undefined when the judge does not take the schemas: a name that nothing has, or that two have. */
  return (draft, files) => {
    const a = ajv[draft];
    try {
      // The root too has a path, or its references would not start where those of the others do.
      for (const [path, schema] of Object.entries(files)) a.addSchema(noShortCut(schema), path);
      const f = a.getSchema(FILES[0]);
      if (!f) return undefined;
      const judge = (d) => { try { return f(d); } catch { return undefined; } };
      judge({});
      return judge;
    } catch {
      return undefined;
    } finally {
      a.removeSchema();
    }
  };
}

/** Every name that a file declares, wherever it stands, as a validator would write it in full. */
function declared(file, schema) {
  const out = [];
  const visit = (v, base) => {
    if (Array.isArray(v)) v.forEach((x) => visit(x, base));
    if (!isObj(v)) return;
    let here = base;
    for (const k of ['$id', 'id', '$anchor']) {
      if (typeof v[k] !== 'string') continue;
      const uri = new URL(k === '$anchor' ? `#${v[k]}` : v[k], here).href;
      out.push(uri);
      if (k !== '$anchor') here = uri.replace(/#.*$/, '');
    }
    Object.values(v).forEach((x) => visit(x, here));
  };
  visit(schema, `repo:///${file}`);
  return out;
}

/** Is a name also in a file that no path leads to from the root? The tool does not read that file, and the judge gets it all the same. */
function strayName(files) {
  const read = new Set([FILES[0]]);
  for (const file of read) for (const [, ref] of JSON.stringify(files[file]).matchAll(/"\$ref":"([^"#]+)/g)) {
    const to = FILES.find((f) => new URL(ref, `repo:///${file}`).href === `repo:///${f}`);
    if (to && files[to]) read.add(to);
  }
  const mine = new Map();
  for (const f of Object.keys(files)) for (const n of declared(f, files[f])) mine.set(n, [...(mine.get(n) ?? []), f]);
  return [...mine.values()].some((at) => at.length > 1 && at.some((f) => !read.has(f)));
}

export function fuzzNames({ diffSchemas, Targets, summarize }, { pairs, seed, show = 5 }) {
  const compile = judges();
  const names = conditions();
  const stats = { pairs: 0, verdicts: {}, judged: 0, broke: 0, excused: 0, wrong: 0, unjudged: 0, same: 0, where: {}, hits: [] };
  for (let n = 0; stats.pairs < pairs; n++) {
    const r = random((seed + Math.imul(n, 0x9e3779b1)) | 0);
    const m = new Maker(r);
    const old = m.all();
    const before = compile(m.draft, old);
    // Mostly what the judge takes, and now and then the rest, where only the answer for no change is looked at.
    if (!before && !r.chance(0.02)) continue;
    // The files as the check of a repository reads them, without git.
    const finder = (files) => new Targets((p) => (files[p] === undefined ? undefined : JSON.stringify(files[p])), () => Object.keys(files));
    const verdict = (now) => summarize(diffSchemas(old[FILES[0]], now[FILES[0]], { file: FILES[0], old: finder(old), now: finder(now) })).class;
    if (verdict(copy(old)) !== 'safe') { stats.wrong++; stats.hits.push({ draft: m.draft, says: 'something', why: 'nothing changed', old, now: old }); }
    const data = before ? Array.from({ length: 40 }, () => m.data()) : [];
    for (let i = 0; i < PAIRS_OF_ONE && stats.pairs < pairs; i++) {
      const { now, added, where } = m.edit(old);
      if (JSON.stringify(now) === JSON.stringify(old)) { stats.same++; continue; }
      const says = verdict(now);
      stats.pairs++;
      stats.verdicts[says] = (stats.verdicts[says] ?? 0) + 1;
      if (says !== 'safe' && says !== 'warning') continue;
      const after = before && !strayName(old) && !strayName(now) && compile(m.draft, now);
      if (!after) { stats.unjudged++; continue; }
      stats.judged++;
      const bad = data.filter((d) => before(d) === true && after(d) === false);
      if (bad.length === 0) continue;
      stats.broke++;
      const hit = bad.find((d) => added.length === 0 || !byConvention(before, after, d, added, names));
      if (hit === undefined) { stats.excused++; continue; }
      stats.wrong++;
      for (const w of where) stats.where[`${says}: ${w}`] = (stats.where[`${says}: ${w}`] ?? 0) + 1;
      if (stats.hits.length < show) stats.hits.push({ draft: m.draft, says, why: 'was valid, is now rejected', data: hit, old, now });
    }
  }
  return stats;
}

const add = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = Array.isArray(v) ? [...(a[k] ?? []), ...v] : isObj(v) ? add(a[k] ?? {}, v) : (a[k] ?? 0) + v; return a; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => { const [k, v] = a.trim().split(/\s+/); return [k, v ?? '1']; }));
  const [pairs, seed, workers, show] = [args.pairs ?? 100_000, args.seed ?? 1, args.workers ?? 1, args.show ?? 5].map(Number);
  if (args.worker) {
    const parts = await Promise.all(['index.js', 'json-schema.js', 'check.js'].map((f) => import(pathToFileURL(resolve(args.tool, f)).href)));
    const tool = Object.assign({}, ...parts);
    process.send(fuzzNames(tool, { pairs, seed, show }), () => process.exit(0));
  } else {
    const parts = Math.ceil(pairs / PART);
    const part = (i) => new Promise((done, fail) => {
      const child = fork(fileURLToPath(import.meta.url), ['--worker', '--tool', args.tool ?? 'dist', '--pairs', String(Math.min(PART, pairs - i * PART)), '--seed', String(seed + i * 1_000_003), '--show', String(show)]);
      child.once('message', done);
      child.once('exit', (code) => { if (code !== 0) fail(new Error(`part ${i} ended with ${code}`)); });
    });
    const started = Date.now();
    const total = {};
    let next = 0;
    await Promise.all(Array.from({ length: workers }, async () => { while (next < parts) add(total, await part(next++)); }));
    console.log(`pairs ${total.pairs} in ${Math.round((Date.now() - started) / 1000)} s: ${Object.entries(total.verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    console.log(`called safe or warning, or not mentioned, and judged: ${total.judged} (${total.unjudged} more the judge does not take). In ${total.broke} data that was valid is now rejected, by the convention in ${total.excused}`);
    console.log(`WRONG: ${total.wrong}`, total.where);
    for (const h of total.hits.sort((a, b) => JSON.stringify(a.old).length - JSON.stringify(b.old).length).slice(0, show)) console.log(`  draft ${h.draft}, ${h.says}: ${JSON.stringify(h.data)} ${h.why}\n    old ${JSON.stringify(h.old)}\n    new ${JSON.stringify(h.now)}`);
    process.exit(total.wrong > 0 ? 1 : 0);
  }
}
