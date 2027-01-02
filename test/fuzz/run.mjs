/*
 * node test/fuzz/run.mjs [--tool dist] [--pairs 20000] [--seed 1] [--workers 1] [--show 10] [--json]
 *
 * Random pairs of schemas, judged by ajv. A pair is wrong when the tool says `safe` or `warning` and ajv finds data that
 * the old schema accepts and the new one rejects, unless the convention in docs/RULES.md is the only reason. It is also
 * wrong when the tool says `safe` and the new schema accepts something new that no added property explains.
 */
import { fork } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ajv } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { byConvention, conditions, without } from './convention.mjs';
import { DRAFTS, Generator, random } from './generate.mjs';

// allErrors, because without it ajv skips `contains` after a list of `items` that is longer than the data.
const options = { strict: false, allErrors: true, validateFormats: false, logger: false, addUsedSchema: false, validateSchema: true, ownProperties: true };
/**
 * Where ajv does not do what the drafts say, so it is no judge. Such a pair is counted and left out.
 * - A dynamic reference that met no dynamic anchor: ajv takes the function that is running, and with a $ref in the
 *   schema there is more than one.
 * - `contains: {}` beside unevaluatedItems evaluates no item, and the same behind a $ref evaluates all.
 * And one that depends on the data: `contains` takes over the answer for the array before when an array is empty, so
 * { additionalProperties: { contains: { type: 'object' } } } accepts { a: [{}], b: [] } although it rejects { b: [] }.
 * There such data is left out.
 */
const AJV_IS_WRONG = [['$dynamicRef', '$ref'], ['$recursiveRef', '$ref'], ['unevaluatedItems', 'contains', '$ref']];
const VERSIONS = 6;
const SAMPLES = 45;
const BUDGET = 12; // milliseconds for one validator
const PART = 20_000;
const STEP = 1_000_003;

class TooSlow extends Error {}

export function judges() {
  const ajv = { 'draft 7': new Ajv(options), '2019-09': new Ajv2019(options), '2020-12': new Ajv2020(options) };
  /** A validator, or undefined when ajv does not take the schema. It answers undefined when ajv is no judge of this data. */
  return (draft, schema, external) => {
    const a = ajv[draft];
    try {
      if (external) a.addSchema(external);
      const f = a.compile(schema);
      const contains = JSON.stringify(schema).includes('"contains":');
      const no = (d) => contains && JSON.stringify(d).includes('[]');
      // A schema that refers to itself several times over can take ajv seconds for one value: such a pair is cut short, and counted.
      const judge = (d) => {
        if (judge.spent > BUDGET || no(d)) return undefined;
        const from = performance.now();
        try { return f(d); } catch { return undefined; } finally { judge.spent += performance.now() - from; }
      };
      judge.spent = 0;
      judge.free = (d) => {
        if (judge.spent > 40 * BUDGET) throw new TooSlow();
        if (no(d)) return undefined;
        const from = performance.now();
        try { return f(d); } catch { return undefined; } finally { judge.spent += performance.now() - from; }
      };
      return judge;
    } catch {
      return undefined;
    } finally {
      a.removeSchema();
    }
  };
}

/** What is wrong with calling this change safe, if anything. */
export function wrong(verdict, before, after, data, added, names) {
  for (const d of data) {
    const [a, b] = [before(d), after(d)];
    if (a === true && b === false && !byConvention(before.free, after.free, d, added, names)) return { data: d, why: 'was valid, is now rejected' };
    if (verdict === 'safe' && a === false && b === true) {
      const bare = without(d, added);
      if (before.free(bare) === false && after.free(bare) === true) return { data: d, why: 'was rejected, is now accepted' };
    }
  }
  return undefined;
}

/** Makes a wrong pair smaller while it stays wrong. */
function shrink(hit, still) {
  let { old, now } = hit;
  const paths = (v, at = []) => (typeof v !== 'object' || v === null ? [] : Object.keys(v).flatMap((k) => [[...at, k], ...paths(Object.getOwnPropertyDescriptor(v, k).value, [...at, k])]));
  const cut = (v, path) => { const c = JSON.parse(JSON.stringify(v)); let at = c; for (const k of path.slice(0, -1)) { if (typeof at !== 'object' || at === null || !Object.hasOwn(at, k)) return c; at = at[k]; } if (typeof at === 'object' && at !== null && Object.hasOwn(at, path.at(-1))) Array.isArray(at) ? at.splice(Number(path.at(-1)), 1) : delete at[path.at(-1)]; return c; };
  for (let again = true, n = 0; again && n < 40; n++) {
    again = false;
    const all = new Map([...paths(old), ...paths(now)].map((p) => [JSON.stringify(p), p]));
    for (const p of all.values()) {
      const [o, w] = [cut(old, p), cut(now, p)];
      if (JSON.stringify(o) === JSON.stringify(old) && JSON.stringify(w) === JSON.stringify(now)) continue;
      if (still(o, w)) { old = o; now = w; again = true; break; }
    }
  }
  return { ...hit, old, now };
}

export function fuzz({ diffJsonSchema, summarize }, { pairs, seed, show = 10, until = Infinity, definitions }) {
  const names = conditions();
  const compile = judges();
  const verdict = (o, n) => {
    const from = performance.now();
    const says = summarize(definitions === undefined ? diffJsonSchema(o, n) : diffJsonSchema(o, n, { definitions })).class;
    stats.slowest = Math.max(stats.slowest, performance.now() - from);
    return says;
  };
  const wrapDef = (doc, sec, key) => ({
    ...(doc.$schema !== undefined ? { $schema: doc.$schema } : {}),
    ...(doc.$id !== undefined ? { $id: doc.$id } : {}),
    ...(doc.$defs !== undefined ? { $defs: doc.$defs } : {}),
    ...(doc.definitions !== undefined ? { definitions: doc.definitions } : {}),
    $ref: `#/${sec}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`,
  });
  const checkPublicDefs = (draft, old, now, g, external, says, added) => {
    for (const sec of ['$defs', 'definitions']) {
      if (typeof old[sec] !== 'object' || old[sec] === null || Array.isArray(old[sec])) continue;
      for (const key of Object.keys(old[sec])) {
        const targetOld = Object.getOwnPropertyDescriptor(old[sec], key)?.value;
        const targetNow = typeof now[sec] === 'object' && now[sec] !== null ? Object.getOwnPropertyDescriptor(now[sec], key)?.value : undefined;
        if (targetOld === undefined || targetNow === undefined) continue;
        const [db, da] = [compile(draft, wrapDef(old, sec, key), external), compile(draft, wrapDef(now, sec, key), external)];
        if (!db || !da) continue;
        const defData = [...Array.from({ length: 12 }, () => g.data(old, targetOld)), ...Array.from({ length: 4 }, () => g.data(now, targetNow))].map((d) => JSON.parse(JSON.stringify(d)));
        const hit = wrong(says, db, da, defData, added, names);
        if (hit) return { ...hit, why: `def ${sec}/${key}: ${hit.why}` };
      }
    }
    return undefined;
  };
  const stats = { pairs: 0, skipped: 0, verdicts: {}, judged: 0, broke: 0, excused: 0, wrong: 0, inert: 0, guess: 0, cut: 0, slowest: 0, keywords: {}, kinds: {}, hits: [] };
  for (let n = 0; stats.pairs < pairs && Date.now() < until; n++) {
    const r = random((seed + Math.imul(n, 0x9e3779b1)) | 0);
    const draft = r.pick(Object.keys(DRAFTS));
    const g = new Generator(r, draft);
    const old = g.document();
    const external = g.external;
    let before; let data;
    const versions = Array.from({ length: VERSIONS }, () => g.edit(old));
    for (const { now, added, kinds } of versions) {
      if (stats.pairs >= pairs) break;
      const says = verdict(old, now);
      stats.verdicts[says] = (stats.verdicts[says] ?? 0) + 1;
      stats.pairs++;
      if (says !== 'safe' && says !== 'warning') continue;
      before ??= compile(draft, old, external) ?? null;
      const after = before && compile(draft, now, external);
      if (!before || !after) { stats.skipped++; continue; }
      if ([old, now].map((v) => JSON.stringify(v)).some((t) => AJV_IS_WRONG.some((ks) => ks.every((k) => t.includes(`"${k}":`))))) { stats.guess++; continue; }
      stats.judged++;
      data ??= Array.from({ length: SAMPLES }, () => g.data(old)).map((d) => JSON.parse(JSON.stringify(d)));
      if (!data.some((d) => before(d) === true)) stats.inert++;
      const all = [...data, ...Array.from({ length: 8 }, () => JSON.parse(JSON.stringify(g.data(now))))];
      const broke = all.some((d) => before(d) === true && after(d) === false);
      if (broke) stats.broke++;
      let bad;
      try {
        bad = wrong(says, before, after, all, added, names);
        if (!bad && definitions === 'public') bad = checkPublicDefs(draft, old, now, g, external, says, added);
      } catch (e) { if (!(e instanceof TooSlow)) throw e; }
      if (before.spent > BUDGET || after.spent > BUDGET) stats.cut++;
      if (!bad) { if (broke) stats.excused++; continue; }
      stats.wrong++;
      let hit = { draft, seed: `${seed}:${n}`, kinds, says, added, old, now, ...bad };
      if (stats.hits.length < show) {
        hit = shrink(hit, (o, w) => { try {
          const v = verdict(o, w);
          if (v !== 'safe' && v !== 'warning') return false;
          const [x, y] = [compile(draft, o, external), compile(draft, w, external)];
          // What the cuts left in only one of the two is an added property now.
          const more = g.grown(o, w);
          return !!x && !!y && wrong(v, x, y, [bad.data], [...added, ...more], names)?.why === bad.why;
        } catch { return false; } });
        if (external && JSON.stringify(hit.old).includes('elsewhere')) hit.external = external;
        stats.hits.push(hit);
      }
    }
    for (const [k, depths] of Object.entries(g.used)) for (const d of depths) { (stats.keywords[draft] ??= {})[k] ??= {}; stats.keywords[draft][k][d] = (stats.keywords[draft][k][d] ?? 0) + 1; }
    for (const { kinds } of versions) for (const k of kinds) stats.kinds[k] = (stats.kinds[k] ?? 0) + 1;
  }
  return stats;
}

const add = (a, b) => { for (const [k, v] of Object.entries(b)) { if (Array.isArray(v)) a[k] = [...(a[k] ?? []), ...v]; else if (typeof v === 'object') a[k] = add(a[k] ?? {}, v); else if (k === 'slowest') a[k] = Math.max(a[k] ?? 0, v); else a[k] = (a[k] ?? 0) + v; } return a; };

/** The keywords of a small wrong pair, to sort the hits by. */
export function features(schema) {
  const g = new Generator(random(1), '2020-12');
  return [...new Set(g.places({ ...schema }).flatMap((p) => (typeof p.s === 'object' ? Object.keys(p.s) : [])))].filter((k) => !['$schema', '$defs'].includes(k)).sort().join(' ');
}

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => { const [k, v] = a.trim().split(/\s+/); return [k, v ?? '1']; }));
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [pairs, seed, workers, show] = [args.pairs ?? 20_000, args.seed ?? 1, args.workers ?? 1, args.show ?? 10].map(Number);
  const started = Date.now();
  let total;
  if (args.worker) {
    const tool = await import(pathToFileURL(resolve(args.tool, 'index.js')).href);
    process.send(fuzz(tool, { pairs, seed, show, ...(args.definitions ? { definitions: args.definitions } : {}), ...(args.seconds ? { until: started + Number(args.seconds) * 1000 } : {}) }), () => process.exit(0));
  } else {
    // One process for each part: ajv keeps all it ever compiled, so a long run in one process ends without memory.
    const parts = Math.ceil(pairs / PART);
    const part = (i) => new Promise((done, fail) => {
      const left = args.seconds ? Number(args.seconds) - (Date.now() - started) / 1000 : undefined;
      if (left !== undefined && left < 1) { done({}); return; }
      const child = fork(fileURLToPath(import.meta.url), ['--worker', '--tool', args.tool ?? 'dist', '--pairs', String(Math.min(PART, pairs - i * PART)), '--seed', String(seed + i * STEP), '--show', String(show), ...(args.definitions ? ['--definitions', args.definitions] : []), ...(left ? ['--seconds', String(left)] : [])]);
      child.once('message', done);
      child.once('exit', (code) => { if (code !== 0) fail(new Error(`part ${i} ended with ${code}`)); });
    });
    total = {};
    let next = 0;
    await Promise.all(Array.from({ length: workers }, async () => { while (next < parts) add(total, await part(next++)); }));
    console.log(`seed ${seed}: ${parts} parts of up to ${PART} pairs with the seeds ${seed} + i * ${STEP}, i = 0 to ${parts - 1}; ${Math.round((Date.now() - started) / 1000)} s with ${workers} at a time`);
    console.log(`pairs ${total.pairs}: ${Object.entries(total.verdicts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    console.log(`called safe or warning and judged by ajv: ${total.judged} (${total.skipped} more are no schema for ajv, and ${total.guess} have a mix of keywords that ajv does not judge as the drafts say; in ${total.inert} ajv accepted none of the data, ${total.cut} were cut short)`);
    console.log(`of these, data that was valid is now rejected in ${total.broke}, all by the convention in ${total.excused}. Slowest answer of the tool: ${Math.round(total.slowest)} ms`);
    for (const [draft, { uri, keywords }] of Object.entries(DRAFTS)) {
      const got = total.keywords[draft] ?? {};
      const missing = keywords.filter((k) => !got[k]);
      const shallow = keywords.filter((k) => got[k] && ![0, 1, 2].every((d) => got[k][d]));
      console.log(`${draft}: ${keywords.length - missing.length} of ${keywords.length} keywords of ${uri} used${missing.length ? `, not ${missing.join(' ')}` : ''}; not at each of the first three levels: ${shallow.join(' ') || 'none'}`);
    }
    const sorted = {};
    for (const h of total.hits) (sorted[features(h.old)] ??= []).push(h);
    console.log(`WRONG: ${total.wrong}`);
    for (const [f, hits] of Object.entries(sorted).sort((a, b) => b[1].length - a[1].length)) {
      const h = hits.sort((a, b) => JSON.stringify(a.old).length - JSON.stringify(b.old).length)[0];
      console.log(`${String(hits.length).padStart(4)} x [${f}]\n       ${h.draft}, seed ${h.seed} (${h.kinds.join(', ')}; added ${JSON.stringify(h.added)}), ${h.says}: ${JSON.stringify(h.data)} ${h.why}\n       old ${JSON.stringify({ ...h.old, $schema: undefined })}\n       new ${JSON.stringify({ ...h.now, $schema: undefined })}${h.external ? `\n       elsewhere ${JSON.stringify(h.external)}` : ''}`);
    }
    if (args.json) console.log(JSON.stringify(total));
    process.exit(total.wrong > 0 ? 1 : 0);
  }
}
