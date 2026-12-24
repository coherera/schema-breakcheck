/*
 * node test/fuzz/readers.mjs [--tool dist] [--pairs 40000] [--seed 1] [--workers 1] [--show 3]
 *
 * Random pairs of small repositories in which one reference can lead to several files: a file next to the schema, a file
 * with the same path from the top, and files elsewhere that have the address as their `$id`, relative or not, at the top or
 * on a schema inside. Readers do
 * not agree on which one is meant. ajv is the judge, once for each reader. A pair is wrong when the tool calls it safe or a
 * warning, or says nothing about it, and one of the readers rejects data that it took before.
 */
import { fork } from 'node:child_process';
import { posix, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ajv } from 'ajv';
import { random } from './generate.mjs';

const ROOTS = ['in/a.json', 'a.json', 'in/deep/a.json'];
const PATHS = ['b.json', 'in/b.json', 'lib/b.json', 'in/lib/b.json', 'in/deep/b.json', 'other/t1.json', 'other/t2.json', 'more/b.json'];
/** Files with one schema in their definitions, which has an `$id` of its own. */
const BUNDLES = ['shared/defs.json', 'defs.json', 'in/defs.json'];
/** ajv finds names under every keyword. */
const HOLDERS = ['definitions', '$defs', 'x-parts'];
const REFS = ['b.json', 'b.json', 'lib/b.json', './b.json', '../b.json', 'in/b.json', '/in/b.json', '/b.json'];
const URLS = ['https://ex.com/s/', 'urn:ex:s/', 'res:'];
const LEAVES = [{}, { type: 'string' }, { type: 'integer' }, { maxLength: 3 }, { minimum: 2 }];
const DATA = ['x', 'a long text', 1, 5, true].map((v) => ({ k: { p: v } }));
const resolveUri = new Ajv().opts.uriResolver.resolve;
const ajv = new Ajv({ strict: false, logger: false, validateSchema: false });
const copy = (v) => JSON.parse(JSON.stringify(v));
const isAbsolute = (id) => /^[a-z]+:/.test(id);

function make(r) {
  const root = r.pick(ROOTS);
  const url = r.chance(0.45) ? r.pick(URLS) : undefined;
  const id = url ? `${url}a.json` : r.pick([undefined, 'a.json', 'a.json', './a.json', 'in/a.json', 'x/a.json']);
  const ref = r.pick(REFS);
  const files = { [root]: { ...(id ? { $id: id } : {}), properties: { k: { $ref: ref } } } };
  for (const path of r.some(PATHS, 2 + r.int(3))) {
    const target = url && resolveUri(id, ref);
    const own = url
      ? r.weighted([[4, undefined], [4, target], [2, target.replace('b.json', '%62.json')], [1, `${url}c.json`]])
      : r.weighted([[5, undefined], [2, 'b.json'], [1, 'lib/b.json'], [1, 'in/b.json'], [1, './b.json']]);
    files[path] = { ...(own ? { $id: own } : {}), properties: { p: r.pick(LEAVES) } };
  }
  if (r.chance(0.6)) for (const path of r.some([...BUNDLES, root, root], 1 + r.int(2))) {
    if (holds(files[path] ?? {})) continue;
    const target = url && resolveUri(id, ref);
    const own = url ? r.pick([target, target.replace('b.json', '%62.json')]) : r.pick(['b.json', 'b.json', '../b.json', 'lib/b.json', '../lib/b.json', 'in/b.json', '/in/b.json', `/${posix.join(posix.dirname(root), ref)}`, `/${posix.join(posix.dirname(id ?? root), ref)}`]);
    const parts = { [r.pick(HOLDERS)]: { x: { $id: own, properties: { p: r.pick(LEAVES) } } } };
    files[path] = path === root ? { ...files[root], ...parts } : { ...(!url && r.chance(0.4) ? { $id: r.pick(['defs.json', 'x/defs.json']) } : {}), ...parts };
  }
  // The reference can also be in a second file, next to the first one.
  if (r.chance(0.3)) {
    const { k } = files[root].properties;
    const hop = posix.join(posix.dirname(root), 'm.json');
    const own = url ? resolveUri(id, 'm.json') : r.pick([undefined, undefined, 'm.json', './m.json', 'sub/m.json', '/in/m.json']);
    files[hop] = { ...(own ? { $id: own } : {}), allOf: [k] };
    files[root] = { ...files[root], properties: { k: { $ref: 'm.json' } } };
  }
  // Without a $schema the tool is not sure that `$id` names a schema.
  if (r.chance(0.7)) for (const path of Object.keys(files)) files[path] = { $schema: 'http://json-schema.org/draft-07/schema#', ...files[path] };
  return { root, files };
}

/** The schema in a file that has the leaf. */
const inside = (schema) => HOLDERS.map((k) => schema[k]?.x).find(Boolean) ?? schema;
const holds = (schema) => inside(schema) !== schema;

/** The address of a file for a reader that takes a relative `$id` for the whole name, and for one that starts it from the path. */
const NAMINGS = [(path, id) => id ?? path, (path, id) => (id === undefined ? path : resolveUri(path, id))];

/** What a validator that has these files says to DATA: each file by its path, and by its `$id`. Undefined when it refuses them. */
function judge(root, files, naming) {
  try {
    for (const [path, { $id, ...schema }] of Object.entries(files)) {
      const name = naming(path, $id);
      ajv.addSchema({ $id: name, ...schema }, name === path || isAbsolute(name) ? undefined : path);
    }
    const f = ajv.getSchema(naming(root, files[root].$id));
    const said = f && DATA.map((d) => f(d));
    return said;
  } catch {
    return undefined;
  } finally {
    ajv.removeSchema();
  }
}

/** The names in a file for a reader, and `own`: those of a schema inside. */
function namesOf(files, path, naming) {
  const plain = (uri) => resolveUri(uri, '').replace(/%62/g, 'b');
  const top = naming(path, files[path].$id);
  return { top: plain(top), own: holds(files[path]) && inside(files[path]).$id ? plain(resolveUri(top, inside(files[path]).$id)) : undefined };
}

/**
 * Some readers. Each has the start file and as many of the others as go together: one that has two files with one name
 * refuses them. It has the same files in both revisions. Which of two it has is open, unless one is the file next to the
 * schema and the name is a relative one, or a schema in the start file has the name as its `$id`: see docs/RULES.md.
 */
function readers(r, root, old, now) {
  const out = [];
  const seen = new Set();
  const all = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((path) => path !== root);
  for (const naming of NAMINGS) {
    const revisions = [old, now].map((files) => {
      const hop = Object.keys(files).find((path) => files[path].allOf);
      const next = posix.join(posix.dirname(root), (hop === undefined ? files[root].properties.k : files[hop].allOf[0]).$ref);
      const names = Object.fromEntries(Object.keys(files).map((path) => [path, namesOf(files, path, naming)]));
      const first = names[next] && !isAbsolute(names[next].top) ? names[next].top : undefined;
      return { files, next, names, first, inside: hop === undefined ? names[root].own : undefined };
    });
    /** Does the convention say that this file does not count here? */
    const silent = (path, { files, names, next, first, inside }) => {
      if (!files[path]) return false;
      const { top, own } = names[path];
      if (inside !== undefined && (own === inside || (top === inside && top !== path))) return true;
      return first !== undefined && path !== next && (top === first || own === first);
    };
    for (let n = 0; n < 8; n++) {
      const set = [root];
      const taken = revisions.map(({ names }) => new Set(Object.values(names[root]).filter((name) => name !== undefined)));
      for (const path of r.some(all, all.length)) {
        if (revisions.some((x) => silent(path, x))) continue;
        const mine = revisions.map(({ names }) => Object.values(names[path] ?? {}).filter((name) => name !== undefined));
        if (mine.some((names, i) => names.some((name) => taken[i].has(name)))) continue;
        mine.forEach((names, i) => names.forEach((name) => taken[i].add(name)));
        set.push(path);
      }
      const key = `${NAMINGS.indexOf(naming)} ${[...set].sort().join()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const only = (files) => Object.fromEntries(set.filter((p) => files[p]).map((p) => [p, files[p]]));
      const [before, after] = [judge(root, only(old), naming), judge(root, only(now), naming)];
      if (before && after) out.push([before, after, set]);
    }
  }
  return out;
}

/** One change of one file. */
function edit(r, root, files) {
  const now = copy(files);
  const others = Object.keys(now).filter((p) => p !== root && !now[p].allOf);
  const at = r.pick(others);
  const kind = r.int(8);
  if (kind === 0) delete now[at];
  else if (kind === 1) now[r.pick([...PATHS, ...BUNDLES])] = copy(now[at]);
  else if (kind === 2) {
    const other = inside(now[r.pick(others)]).$id;
    if (other === undefined) delete inside(now[at]).$id;
    else inside(now[at]).$id = other;
  } else {
    const it = r.pick([...others, ...(holds(now[root]) ? [root] : [])]);
    inside(now[it]).properties.p = r.pick(LEAVES);
    return { now, at: it };
  }
  return { now, at };
}

export function fuzzReaders({ diffSchemas, Targets, summarize }, { pairs, seed, show = 3 }) {
  const stats = { pairs: 0, verdicts: {}, judged: 0, broke: 0, wrong: 0, hits: [] };
  for (let n = 0; stats.pairs < pairs; n++) {
    const r = random((seed + Math.imul(n, 0x9e3779b1)) | 0);
    const { root, files: old } = make(r);
    const { now, at } = edit(r, root, old);
    if (JSON.stringify(now) === JSON.stringify(old)) continue;
    stats.pairs++;
    const finder = (files) => new Targets((p) => (files[p] === undefined ? undefined : JSON.stringify(files[p])), () => Object.keys(files).sort());
    const says = summarize(diffSchemas(old[root], now[root], { file: root, old: finder(old), now: finder(now) })).class;
    stats.verdicts[says] = (stats.verdicts[says] ?? 0) + 1;
    // `breaking` and `unknown` are never wrong here. Some of them are judged too, to see that the pairs are worth a look.
    const quiet = says === 'safe' || says === 'warning';
    if (!quiet && n % 8 > 0) continue;
    const all = readers(r, root, old, now);
    if (all.length > 0) stats.judged++;
    const hit = all.map(([b, a, set]) => [set, DATA.find((_, i) => b[i] === true && a[i] === false)]).find(([, d]) => d !== undefined);
    if (!hit) continue;
    stats.broke++;
    if (!quiet) continue;
    stats.wrong++;
    if (stats.hits.length < show) stats.hits.push({ root, changed: at, read: hit[0], data: hit[1], old, now: now[at] });
  }
  return stats;
}

const add = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = Array.isArray(v) ? [...(a[k] ?? []), ...v] : typeof v === 'object' ? add(a[k] ?? {}, v) : (a[k] ?? 0) + v; return a; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => { const [k, v] = a.trim().split(/\s+/); return [k, v ?? '1']; }));
  const [pairs, seed, workers, show] = [args.pairs ?? 40_000, args.seed ?? 1, args.workers ?? 1, args.show ?? 3].map(Number);
  if (args.worker) {
    const parts = await Promise.all(['index.js', 'json-schema.js', 'check.js'].map((f) => import(pathToFileURL(resolve(args.tool, f)).href)));
    process.send(fuzzReaders(Object.assign({}, ...parts), { pairs, seed, show }));
  } else {
    const all = await Promise.all(Array.from({ length: workers }, (_, i) => new Promise((done, fail) => {
      const child = fork(fileURLToPath(import.meta.url), ['--worker', '1', '--tool', args.tool ?? 'dist', '--pairs', String(Math.ceil(pairs / workers)), '--seed', String(seed + i * 1_000_003), '--show', String(show)]);
      let got;
      child.on('message', (m) => { got = m; });
      child.on('close', (code) => (got ? done(got) : fail(new Error(`a worker stopped with ${code}`))));
    })));
    const { hits, ...stats } = all.reduce(add, {});
    for (const h of hits.slice(0, show)) console.log(JSON.stringify(h, null, 1));
    console.log(JSON.stringify(stats));
    process.exitCode = stats.wrong > 0 || stats.broke === 0 ? 1 : 0;
  }
}
