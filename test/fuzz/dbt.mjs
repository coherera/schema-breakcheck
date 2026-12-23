/*
 * node test/fuzz/dbt.mjs [--tool dist] [--pairs 100000] [--seed 1] [--workers 1] [--show 5]
 *
 * Random pairs of a dbt model: with versions and without, with an alias and without, stated as null, by the model, by a
 * version or by dbt_project.yml. The judge is a small model of what dbt builds, written from its documentation (the links
 * are below) and not from the source of the tool. A pair is wrong when the tool calls it safe or a warning, or says
 * nothing about it, and something that people query is gone, has another name, or lost what its contract promised. A
 * change with which dbt stops with an error is left out: that fails a build, and breaks nobody who queries (docs/RULES.md).
 */
import { fork } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { random } from './generate.mjs';
import { toYaml } from './text.mjs';

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const copy = (v) => JSON.parse(JSON.stringify(v));
const NAME = 'dim';
const PART = 20_000;
const PAIRS_OF_ONE = 5;
const VALUES = {
  alias: [NAME, `${NAME}_v1`, `${NAME}_v2`, 'other', null],
  schema: ['mart', 'raw', null],
  materialized: ['table', 'view', 'ephemeral', 'incremental'],
  enabled: [true, false],
  access: ['private', 'protected', 'public'],
  group: ['one', 'two'],
  contract: [{ enforced: true }, { enforced: false }, {}],
};

/** What a version inherits, and what it says itself: https://docs.getdbt.com/reference/resource-properties/versions */
function columnsOf(model, version) {
  const mine = model.columns ?? [];
  const own = version?.columns ?? [];
  const rule = own.find((c) => Object.hasOwn(c, 'include'));
  const all = !rule || rule.include === 'all' || rule.include === '*';
  const out = new Map(mine.filter((c) => (all || rule.include.includes(c.name)) && !(rule?.exclude ?? []).includes(c.name)).map((c) => [c.name, c.data_type]));
  for (const c of own) if (c.name) out.set(c.name, c.data_type);
  return [...out];
}

/** The latter wins, a null too, and a contract is merged: https://docs.getdbt.com/reference/model-configs#configuring-models */
function merged(...configs) {
  const out = {};
  for (const c of configs) for (const [k, v] of Object.entries(c ?? {})) out[k] = k === 'contract' && isObj(v) ? { ...out[k], ...v } : v;
  return out;
}

/** Everything that dbt builds for the model, by version. Undefined when dbt stops with an error. */
export function builds(model, project = {}) {
  const versions = model.versions?.length > 0 ? model.versions : [undefined];
  const out = new Map();
  const names = new Set();
  for (const version of versions) {
    const c = merged(project, model.config, version?.config);
    const id = version === undefined ? '' : String(version.v);
    // https://docs.getdbt.com/reference/resource-configs/access: private models belong to a group.
    if (c.access === 'private' && !c.group && c.enabled !== false) return undefined;
    if (c.access === 'public' && c.materialized === 'ephemeral' && c.enabled !== false) return undefined;
    const enforced = c.contract?.enforced === true;
    const columns = columnsOf(model, version);
    // https://docs.getdbt.com/reference/resource-configs/contract: every column needs its data_type then, also in a model that is not built.
    if (enforced && (columns.length === 0 || columns.some(([, type]) => !type))) return undefined;
    // https://docs.getdbt.com/reference/resource-configs/contract#incremental-models-and-on_schema_change: it has to be stated.
    if (enforced && c.materialized === 'incremental') return undefined;
    if (c.enabled === false) continue;
    // https://docs.getdbt.com/reference/resource-properties/versions#alias
    const name = c.alias || (version === undefined ? NAME : `${NAME}_v${id.replaceAll('.', '_')}`);
    const relation = `${c.schema ?? ''}.${name}`;
    // Two with one name, also when one of them is not built: https://docs.getdbt.com/docs/build/custom-aliases
    if (names.has(relation)) return undefined;
    names.add(relation);
    if (c.materialized === 'ephemeral') continue;
    out.set(id, { relation, access: c.access ?? 'protected', group: c.group, enforced, columns, byProject: enforced && model.config?.contract?.enforced === undefined && version?.config?.contract?.enforced === undefined });
  }
  return out;
}

const LEVEL = ['private', 'protected', 'public'];
/** What people who used the old build cannot do any more. Undefined when they still can do all. */
export function lost(before, after) {
  for (const [id, a] of before) {
    const b = after.get(id);
    if (!b) return `${id || 'the model'} is not built`;
    if (a.relation !== b.relation) return `${a.relation} is now ${b.relation}`;
    if (LEVEL.indexOf(b.access) < LEVEL.indexOf(a.access)) return `access went from ${a.access} to ${b.access}`;
    if (a.access === 'private' && b.access === 'private' && a.group !== b.group) return 'the group of a private model changed';
    if (!a.enforced) continue;
    // The tool says in every answer about such a column that it does not see this contract.
    const contract = a.byProject ? 'by dbt_project.yml: ' : '';
    if (!b.enforced) return `${contract}the contract is gone`;
    const there = new Map(b.columns);
    for (const [name, type] of a.columns) if (there.get(name) !== type) return `${contract}column ${name} is ${there.has(name) ? 'of another type' : 'gone'}`;
    if (a.columns.some(([name], i) => b.columns[i]?.[0] !== name)) return `${contract}the columns are in another order`;
  }
  return undefined;
}

export class Maker {
  constructor(r) { this.r = r; }

  config(p) {
    const { r } = this;
    const out = Object.fromEntries(Object.entries(VALUES).filter(() => r.chance(p)).map(([k, list]) => [k, copy(r.pick(list))]));
    if (out.access === 'private' && r.chance(0.9)) out.group ??= 'one';
    return out;
  }

  columns(p = 0.85) { return this.r.some(['a', 'b', 'c', 'd'], 1 + this.r.int(3)).map((name) => ({ name, ...(this.r.chance(p) ? { data_type: this.r.pick(['int', 'text', 'date']) } : {}) })); }

  version(v) {
    const { r } = this;
    const out = { v };
    if (r.chance(0.6)) out.config = this.config(0.2);
    if (r.chance(0.3)) out.columns = [{ include: r.chance(0.6) ? 'all' : r.some(['a', 'b', 'c'], 2), ...(r.chance(0.3) ? { exclude: [r.pick(['a', 'b'])] } : {}) }, ...(r.chance(0.3) ? this.columns() : [])];
    if (Array.isArray(out.columns?.[0]?.include)) delete out.columns[0].exclude;
    return out;
  }

  model() {
    const { r } = this;
    const out = { name: NAME };
    if (r.chance(0.8)) out.config = this.config(0.25);
    if (r.chance(0.8)) out.columns = this.columns();
    if (r.chance(0.6)) out.versions = r.some([1, 2, 1.5], r.weighted([[1, 0], [5, 1], [5, 2], [1, 3]])).map((v) => this.version(v));
    return out;
  }

  edit(old) {
    const { r } = this;
    const now = copy(old);
    for (let i = r.weighted([[5, 1], [2, 2]]); i > 0; i--) {
      const config = (now.config ??= {});
      r.weighted([
        [6, () => { if (Object.hasOwn(config, 'alias')) delete config.alias; else config.alias = r.pick(VALUES.alias); }],
        [6, () => { const k = r.pick(Object.keys(VALUES)); if (Object.hasOwn(config, k) && r.chance(0.5)) delete config[k]; else config[k] = copy(r.pick(VALUES[k])); }],
        [4, () => { const c = (now.columns ??= []); const n = r.pick(['a', 'b', 'c', 'd', 'e']); const at = c.findIndex((x) => x.name === n); if (at >= 0) c.splice(at, 1); else c.splice(r.int(c.length + 1), 0, { name: n, data_type: 'int' }); }],
        [2, () => { const c = r.pick(now.columns ?? []); if (c) { if (r.chance(0.3)) delete c.data_type; else c.data_type = r.pick(['int', 'text', 'date']); } }],
        [1, () => { now.columns?.reverse(); }],
        [1, () => { now.description = 'new'; }],
        [1, () => { if (now.versions && r.chance(0.5)) now.versions = [...now.versions.slice(1), ...(r.chance(0.5) ? [this.version(3)] : [])]; }],
      ])();
      if (Object.keys(config).length === 0 && r.chance(0.7)) delete now.config;
    }
    return now;
  }
}

/** Which kind of model a pair is about, for the count. */
const kind = (a, b) => `${a.versions?.length || b.versions?.length ? 'versions' : 'no versions'}, ${[a, b].map((m) => (m.config?.alias ? 'alias' : 'no alias')).join(' to ')}`;

export function fuzzDbt({ diffDbt, summarize }, { pairs, seed, show = 5 }) {
  const stats = { pairs: 0, verdicts: {}, judged: 0, broke: 0, wrong: 0, unjudged: 0, same: 0, excused: 0, kinds: {}, written: {}, hits: [] };
  for (let n = 0; stats.pairs < pairs; n++) {
    const r = random((seed + Math.imul(n, 0x9e3779b1)) | 0);
    const m = new Maker(r);
    const settings = r.chance(0.5) ? {} : m.config(0.15);
    const old = m.model();
    const before = builds(old, settings);
    if (!before && !r.chance(0.02)) continue;
    const how = r.chance(0.5) ? {} : { aliases: 0.6, merge: 0.4, escape: r.chance(0.3) ? 0.1 : 0 };
    const project = JSON.stringify({ name: 'p', models: r.chance(0.5) ? { p: Object.fromEntries(Object.entries(settings).map(([k, v]) => [`+${k}`, v])) } : Object.fromEntries(Object.entries(settings).map(([k, v]) => [`+${k}`, v])) });
    const files = (model, salt) => ({ 'dbt_project.yml': project, 'models/s.yml': toYaml({ models: [model] }, random(salt), how, stats.written), 'models/dim.sql': '', ...Object.fromEntries(['1', '2', '1.5', '3'].map((v) => [`models/dim_v${v}.sql`, ''])) });
    const verdict = (now, salt) => summarize(diffDbt(files(old, 1), files(now, salt))).class;
    if (verdict(copy(old), 2) !== 'safe') { stats.wrong++; stats.hits.push({ says: 'something', why: 'nothing changed', settings, old, now: old }); }
    for (let i = 0; i < PAIRS_OF_ONE && stats.pairs < pairs; i++) {
      const now = m.edit(old);
      if (JSON.stringify(now) === JSON.stringify(old)) { stats.same++; continue; }
      const says = verdict(now, 3 + i);
      stats.pairs++;
      stats.verdicts[says] = (stats.verdicts[says] ?? 0) + 1;
      const k = (stats.kinds[kind(old, now)] ??= { pairs: 0, broke: 0, calm: 0 });
      k.pairs++;
      if (!before) { stats.unjudged++; continue; }
      const after = builds(now, settings);
      if (!after) { stats.unjudged++; continue; }
      const why = lost(before, after);
      if (why) k.broke++;
      if (says !== 'safe' && says !== 'warning') continue;
      stats.judged++;
      k.calm++;
      if (!why) continue;
      stats.broke++;
      // docs/RULES.md: a contract that is only in dbt_project.yml is not seen, and the warning says so.
      if (says === 'warning' && why.startsWith('by dbt_project.yml')) { stats.excused++; continue; }
      stats.wrong++;
      if (stats.hits.length < show) stats.hits.push({ says, why, settings, old, now });
    }
  }
  return stats;
}

const add = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = Array.isArray(v) ? [...(a[k] ?? []), ...v] : isObj(v) ? add(a[k] ?? {}, v) : (a[k] ?? 0) + v; return a; };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => { const [k, v] = a.trim().split(/\s+/); return [k, v ?? '1']; }));
  const [pairs, seed, workers, show] = [args.pairs ?? 100_000, args.seed ?? 1, args.workers ?? 1, args.show ?? 5].map(Number);
  if (args.worker) {
    process.send(fuzzDbt(await import(pathToFileURL(resolve(args.tool, 'index.js')).href), { pairs, seed, show }), () => process.exit(0));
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
    console.log(`called safe or warning, or not mentioned, and judged: ${total.judged} (${total.unjudged} pairs have a model that dbt does not take). In ${total.broke} something is lost, ${total.excused} of them by a contract in dbt_project.yml`);
    for (const [k, n] of Object.entries(total.kinds).sort()) console.log(`  ${k}: ${n.pairs} pairs, something is lost in ${n.broke}, called safe or warning ${n.calm}`);
    console.log(`  written: ${JSON.stringify(total.written)}`);
    console.log(`WRONG: ${total.wrong}`);
    for (const h of total.hits.sort((a, b) => JSON.stringify(a).length - JSON.stringify(b).length).slice(0, show)) console.log(`  ${h.says}: ${h.why}\n    dbt_project.yml ${JSON.stringify(h.settings)}\n    old ${JSON.stringify(h.old)}\n    new ${JSON.stringify(h.now)}`);
    process.exit(total.wrong > 0 ? 1 : 0);
  }
}
