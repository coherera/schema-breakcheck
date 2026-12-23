/*
 * Random JSON Schemas, random edits of them, and data for them. Written from the JSON Schema specification and the
 * meta-schemas of the three drafts (which ajv ships), and on purpose not from the source of the tool: it knows nothing
 * about what the tool finds hard.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const meta = (path) => require(`ajv/dist/refs/${path}.json`);
const vocabularies = (draft, names) => names.map((n) => meta(`json-schema-${draft}/meta/${n}`));

/** Every keyword of a draft, as its own meta-schema lists them. */
const keywordsOf = (metas) => [...new Set(metas.flatMap((m) => Object.keys(m.properties ?? {})))].sort();
export const DRAFTS = {
  'draft 7': { uri: 'http://json-schema.org/draft-07/schema#', keywords: keywordsOf([meta('json-schema-draft-07')]) },
  '2019-09': { uri: 'https://json-schema.org/draft/2019-09/schema', keywords: keywordsOf([meta('json-schema-2019-09/schema'), ...vocabularies('2019-09', ['core', 'applicator', 'validation', 'meta-data', 'format', 'content'])]) },
  '2020-12': { uri: 'https://json-schema.org/draft/2020-12/schema', keywords: keywordsOf([meta('json-schema-2020-12/schema'), ...vocabularies('2020-12', ['core', 'applicator', 'unevaluated', 'validation', 'meta-data', 'format-annotation', 'content'])]) },
};

/** Keywords that hold other schemas say the most about data, and two of them together more still, so they are drawn more often. */
const holds = (metas) => new Set(metas.flatMap((m) => Object.entries(m.properties ?? {}).filter(([, v]) => /"\$(ref|dynamicRef|recursiveRef)":"(#|#meta|#\/(definitions|\$defs)\/schemaArray)"/.test(JSON.stringify(v))).map(([k]) => k)));
const HOLDERS = holds([meta('json-schema-draft-07'), ...vocabularies('2019-09', ['applicator', 'content']), ...vocabularies('2020-12', ['applicator', 'unevaluated', 'content'])]);

/** mulberry32: small, seeded, the same everywhere. */
export function random(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  const pick = (list) => list[int(list.length)];
  const chance = (p) => next() < p;
  const some = (list, n) => { const l = [...list]; const out = []; while (out.length < n && l.length > 0) out.push(l.splice(int(l.length), 1)[0]); return out; };
  const weighted = (table) => { let at = next() * table.reduce((a, [w]) => a + w, 0); for (const [w, x] of table) if ((at -= w) < 0) return x; return table.at(-1)[1]; };
  return { next, int, pick, chance, some, weighted };
}

/**
 * Few names, so that they collide; some are also keywords, or names every JavaScript object has. Those last ones only in
 * draft 7: ajv takes them for evaluated in unevaluatedProperties, which draft 7 does not have.
 */
const PLAIN = ['id', 'note', 'o', 'kind', 'tag'];
const PROTOTYPE = ['constructor', 'toString', '__proto__'];
const ODD = ['ab_cd_id', 'aa', 'n1', 'x-note', 'properties', '$ref', 'items', 'required', ...PROTOTYPE, '0', 'a/b', 'a~1b', 'ä', 'not', 'length'];

export class Generator {
  constructor(r, draft) {
    this.r = r;
    this.draft = draft;
    this.keywords = DRAFTS[draft].keywords;
    this.often = this.keywords.flatMap((k) => (HOLDERS.has(k) ? [k, k, k] : [k]));
    this.names = [...r.some(PLAIN, 2 + r.int(2)), ...r.some(draft === 'draft 7' ? ODD : ODD.filter((n) => !PROTOTYPE.includes(n)), r.chance(0.35) ? 2 : 0)];
    this.used = {};
    this.defs = [];
  }

  name() { return this.r.pick(this.names); }

  /**
   * A regular expression that tells one name, or a few, from all others: it matches only those, or all but those. By
   * lookahead, by the characters a name has, by its length, and by alternation.
   */
  apart(name = this.name()) {
    const { r } = this;
    const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    const few = [...new Set([name, ...r.some(this.names, r.int(3))])].map(esc).join('|');
    const [first, last, n] = [name[0], name.at(-1), name.length].map(String);
    const plain = (c) => (/[a-z0-9]/i.test(c) ? c : 'n');
    return r.pick([
      () => `^(?!(${few})$)`, () => `^(?!${esc(name)}$).*$`, () => `^(?!.*${esc(last)}$)`, () => `^(?=(${few})$)`,
      () => `^[^${plain(first)}]`, () => `[^${plain(last)}]$`, () => `^[${plain(first)}]`, () => `^[^${plain(first)}_A-Z]`,
      () => `^.{${n}}$`, () => `^.{${Number(n) + 1},}$`, () => `^.{0,${Math.max(0, Number(n) - 1)}}$`, () => `^(.{0,${Math.max(0, Number(n) - 1)}}|.{${Number(n) + 1},})$`,
      () => `^(${few})$`, () => `^(${few}|[^a-z].*)$`,
    ])();
  }

  /** A regular expression that matches the name, or almost does: literals, classes, groups, repeats, alternatives, back-references. */
  pattern(name = this.name()) {
    const { r } = this;
    if (r.chance(0.35)) return this.apart(name);
    const esc = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    const cls = (c) => (/[a-z]/.test(c) ? r.pick(['[a-z]', '\\w', '.', '[a-z_]', '[^0-9]']) : /[0-9]/.test(c) ? r.pick(['[0-9]', '\\d', '\\w']) : /[A-Z]/.test(c) ? '[A-Za-z]' : '.');
    const atom = (part) => {
      if (part === '') return '';
      const q = r.weighted([[2, 0], [2, 1], [2, 2], [3, 3], [1, 4], [1, 5]]);
      if (q === 0) return esc(part);
      if (q === 1) return [...part].map(cls).join('');
      if (q === 2) return `${r.pick(['[a-z_]', '\\w', '.', '[^/]'])}${r.pick(['+', '*', `{${part.length}}`, '{1,}'])}`;
      if (q === 3) return `(${r.pick(['', '?:'])}${r.pick(['[a-z]+', '[a-z]+_', '\\w', '.', `${esc(part)}`])}${r.pick(['', '|q', '|[a-z]+_?'])})${r.pick(['', '+', '*', '{1,9}'])}`;
      if (q === 4) return `(${cls(part[0])})\\1*${part.length > 1 ? '.*' : ''}`;
      return `(?${r.pick(['=', '!'])}${r.pick(['q', cls(part[0])])})${esc(part)}`;
    };
    const cut = r.int(name.length + 1);
    let out = r.pick([() => esc(name), () => esc(name.slice(0, 1)), () => atom(name.slice(0, cut)) + atom(name.slice(cut)), () => atom(name)])();
    if (r.chance(0.75)) out = `^${out}`;
    if (r.chance(0.35)) out = `${out}$`;
    if (r.chance(0.03)) out = `${out}|${'z'.repeat(501)}`;
    try { new RegExp(out, 'u'); } catch { return `^${esc(name.slice(0, 1))}`; }
    return out;
  }

  scalar() { return this.r.pick(['x', 'xy', 'long text', '', 5, 0, -1, 1.5, 12, true, false, null]); }

  value(depth = 2) {
    const { r } = this;
    const q = r.next();
    if (depth <= 0 || q < 0.55) return this.scalar();
    if (q < 0.85) return this.object(depth);
    return Array.from({ length: r.int(3) }, () => this.value(depth - 1));
  }

  object(depth = 2) { return this.build(this.r.some(this.names, this.r.int(3)).map((n) => [n, this.value(depth - 1)])); }

  build(entries) {
    const o = {};
    for (const [k, v] of entries) Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
    return o;
  }

  map(n, f, key = () => this.name()) { return this.build(Array.from({ length: n }, () => [key(), f()])); }

  type() { return this.r.pick(['string', 'integer', 'number', 'boolean', 'null', 'object', 'array']); }

  /** A value for a keyword, in the form its draft gives it. Undefined when the draft has none that is useful here. */
  keyword(k, depth) {
    const { r } = this;
    const sub = () => this.schema(depth - 1);
    const list = (n = 1 + r.int(2)) => Array.from({ length: n }, sub);
    const text = () => r.pick(['a', 'b', 'some text']);
    const make = {
      $id: () => undefined, id: () => undefined, $schema: () => undefined, $vocabulary: () => undefined, // set at the top only, or not useful in one file
      $anchor: () => { const a = `a${this.anchors = (this.anchors ?? 0) + 1}`; this.targets?.push(`#${a}`); return a; },
      $dynamicAnchor: () => { const a = `d${this.anchors = (this.anchors ?? 0) + 1}`; this.targets?.push(`#${a}`); return a; },
      $recursiveAnchor: () => r.chance(0.5),
      $ref: () => this.ref(), $dynamicRef: () => this.ref(), $recursiveRef: () => '#',
      $comment: text, title: text, description: text, default: () => this.value(), examples: () => [this.value()],
      deprecated: () => r.chance(0.5), readOnly: () => r.chance(0.5), writeOnly: () => r.chance(0.5),
      $defs: () => undefined, definitions: () => undefined, // see top()
      type: () => (r.chance(0.8) ? (r.chance(0.6) ? 'object' : this.type()) : r.some(['string', 'integer', 'number', 'object', 'array', 'null'], 2)),
      const: () => (r.chance(0.6) ? this.object() : this.value()),
      enum: () => Array.from(new Map(Array.from({ length: 1 + r.int(3) }, () => { const v = r.chance(0.6) ? this.object() : this.value(); return [JSON.stringify(v), v]; })).values()),
      multipleOf: () => r.pick([1, 2, 5]), minimum: () => r.int(6), maximum: () => r.int(13), exclusiveMinimum: () => r.int(6), exclusiveMaximum: () => 1 + r.int(12),
      minLength: () => r.int(3), maxLength: () => r.int(6), pattern: () => this.pattern(), format: () => r.pick(['date', 'email', 'uri']),
      minItems: () => r.int(2), maxItems: () => r.int(3), uniqueItems: () => r.chance(0.8), minContains: () => r.int(2), maxContains: () => r.int(3),
      minProperties: () => r.int(3), maxProperties: () => r.int(4),
      required: () => r.some(this.names, 1), dependentRequired: () => this.map(1, () => r.some(this.names, 1)),
      properties: () => this.map(1 + r.int(2), sub), patternProperties: () => this.map(1, sub, () => this.pattern()),
      additionalProperties: () => (r.chance(0.35) ? r.chance(0.35) : sub()), unevaluatedProperties: () => (r.chance(0.35) ? r.chance(0.35) : sub()),
      propertyNames: () => r.pick([{ maxLength: 6 }, { pattern: this.pattern() }, { enum: [...this.names] }, true, { minLength: 1 }, sub()]),
      dependentSchemas: () => this.map(1, sub), dependencies: () => this.map(1, () => (r.chance(0.5) ? r.some(this.names, 1) : sub())),
      items: () => (this.draft !== '2020-12' && r.chance(0.2) ? list() : sub()), prefixItems: () => list(), additionalItems: () => (r.chance(0.3) ? false : sub()),
      unevaluatedItems: () => (r.chance(0.3) ? r.chance(0.3) : sub()), contains: sub,
      allOf: () => list(), anyOf: () => list(2), oneOf: () => list(2), not: sub, if: sub, then: sub, else: sub,
      contentEncoding: () => 'base64', contentMediaType: () => 'application/json', contentSchema: sub,
    };
    if (!Object.hasOwn(make, k)) throw new Error(`the generator has no value for the keyword ${k}`);
    return make[k]();
  }

  ref() {
    const { r } = this;
    if (this.external && r.chance(0.15)) return 'https://elsewhere.example/part.json';
    if (this.targets?.length && r.chance(0.2)) return r.pick(this.targets);
    return r.pick(['#', ...Array.from({ length: 4 }, () => `#/$defs/${r.pick(['A', 'B', 'C'])}`)]);
  }

  schema(depth) {
    const { r } = this;
    if (r.chance(0.04)) return r.chance(0.7);
    // The same few schemas turn up again and again in real files, and a comparison is easiest to fool when things are equal.
    if (depth <= 0 || r.chance(0.2)) return r.pick([() => ({ type: 'string' }), () => ({ type: 'integer' }), () => ({ type: this.type() }), () => ({ type: 'string', maxLength: 2 }), () => ({ type: ['string', 'integer'] }), () => ({}), () => ({ enum: [this.scalar(), this.scalar()].filter((v, i, a) => a.indexOf(v) === i) }), () => ({ const: this.value(1) }), () => ({ minimum: 3 }), () => ({ required: [this.name()] }), () => ({ properties: this.build([[this.name(), { type: this.type() }]]) })])();
    const out = {};
    const put = (k) => {
      if (Object.hasOwn(out, k)) return;
      const v = this.keyword(k, depth);
      if (v === undefined) return;
      out[k] = v;
      this.used[k] ??= new Set();
      this.used[k].add(this.top - depth);
    };
    if (r.chance(0.75)) put('properties');
    if (r.chance(0.3)) put('type');
    const extra = r.weighted([[2, 0], [5, 1], [4, 2], [2, 3], [1, 4]]);
    // Now and then a keyword another draft has: a schema is not always written for the draft it names.
    for (let i = 0; i < extra; i++) put(r.pick(r.chance(0.06) ? DRAFTS[r.pick(Object.keys(DRAFTS))].keywords : this.often));
    if (r.chance(0.02)) out[r.pick(['x-custom', 'madeUp', 'discriminator'])] = this.value(1);
    return out;
  }

  /**
   * Two or three keywords, any of the draft, in one small schema at any depth: most mistakes need two
   * keywords that meet, and in a schema with everything at random a given two rarely do.
   */
  meeting() {
    const { r } = this;
    const level = r.int(3);
    const s = {};
    const put = (o, k, v = this.keyword(k, 1 + r.int(2))) => { if (v !== undefined && !Object.hasOwn(o, k)) { o[k] = v; ((this.used[k] ??= new Set()).add(level)); } };
    if (r.chance(0.6)) put(s, 'properties', this.map(1, () => (r.chance(0.5) ? {} : this.schema(1))));
    for (let i = r.pick([2, 2, 3]); i > 0; i--) put(s, r.pick(this.often));
    let out = s;
    for (let i = 0; i < level; i++) {
      const outer = {};
      if (r.chance(0.6)) outer.properties = this.build([[this.name(), out]]);
      else {
        const k = r.pick(this.keywords.filter((x) => HOLDERS.has(x)));
        const v = this.keyword(k, 1 + r.int(2));
        // The place for a schema in this keyword gets this one.
        const at = this.places({ [k]: v }).find((p) => p.owner && (p.owner === v || p.key === k));
        if (!at) { outer.properties = this.build([[this.name(), out]]); }
        else if (at.key === k) outer[k] = out;
        else { Object.defineProperty(at.owner, at.key, { value: out, enumerable: true, configurable: true, writable: true }); outer[k] = v; }
      }
      if (r.chance(0.3)) put(outer, r.pick(this.keywords));
      out = outer;
    }
    return out;
  }

  /** A whole schema: definitions first, so that references lead somewhere. */
  document() {
    const { r } = this;
    this.top = 1 + r.int(3);
    this.targets = [];
    this.external = r.chance(0.06) ? {} : undefined;
    const defs = {};
    for (const d of ['A', 'B', 'C']) defs[d] = this.schema(r.int(3));
    let body = r.chance(0.5) ? this.meeting() : this.schema(this.top);
    if (typeof body === 'boolean') body = {};
    const extra = {};
    for (const k of ['$defs', 'definitions', '$schema']) if (this.keywords.includes(k)) (this.used[k] ??= new Set()).add(0);
    if (r.chance(0.05)) { extra.$id = 'https://here.example/root.json'; (this.used.$id ??= new Set()).add(0); }
    if (this.external) { const targets = this.targets; const e = this.external; this.external = undefined; this.targets = []; Object.assign(e, { $id: 'https://elsewhere.example/part.json', $defs: { A: {}, B: {}, C: {} }, ...Object(this.schema(2)) }); this.targets = targets; this.external = e; }
    return { $schema: DRAFTS[this.draft].uri, ...extra, ...body, $defs: defs };
  }

  /* Edits */

  /** Every place that holds a schema: its owner and key. Found by the form of the draft, so nothing inside const, enum, default or examples. */
  places(root) {
    const maps = ['properties', 'patternProperties', 'dependentSchemas', 'dependencies', '$defs', 'definitions'];
    const lists = ['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items'];
    const single = ['items', 'additionalItems', 'additionalProperties', 'unevaluatedItems', 'unevaluatedProperties', 'propertyNames', 'contains', 'not', 'if', 'then', 'else', 'contentSchema'];
    const out = [];
    const visit = (s, owner, key) => {
      if (typeof s === 'boolean') { if (owner) out.push({ s, owner, key }); return; }
      if (typeof s !== 'object' || s === null || Array.isArray(s)) return;
      out.push({ s, owner, key });
      for (const k of maps) if (Object.hasOwn(s, k) && typeof s[k] === 'object' && s[k] !== null) for (const n of Object.keys(s[k])) if (!Array.isArray(s[k][n])) visit(Object.getOwnPropertyDescriptor(s[k], n).value, s[k], n);
      for (const k of lists) if (Array.isArray(s[k])) s[k].forEach((x, i) => visit(x, s[k], i));
      for (const k of single) if (Object.hasOwn(s, k) && !Array.isArray(s[k])) visit(s[k], s, k);
    };
    visit(root, undefined, undefined);
    return out;
  }

  /** The names in every `properties` of this value. */
  declared(v) {
    return typeof v === 'object' && v !== null ? this.places({ allOf: [{ properties: {} }], $defs: { v } }).flatMap((p) => (typeof p.s === 'object' && typeof p.s.properties === 'object' && p.s.properties !== null ? Object.keys(p.s.properties) : [])) : [];
  }

  /** The names of the properties that `after` has and `before`, in the same place, has not, with all that they declare. */
  grown(before, after) {
    const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
    if (!isObj(after)) return [];
    if (!isObj(before)) return this.declared(after);
    const get = (o, k) => (o !== null && typeof o === 'object' ? Object.getOwnPropertyDescriptor(o, k)?.value : undefined);
    return Object.keys(after).flatMap((k) => {
      const [x, y] = [get(before, k), get(after, k)];
      if (['const', 'enum', 'default', 'examples', 'required'].includes(k) || typeof y !== 'object' || y === null) return [];
      const map = ['properties', 'patternProperties', 'dependentSchemas', 'dependencies', '$defs', 'definitions'].includes(k);
      if (!map && !Array.isArray(y)) return this.grown(x, y);
      return Object.keys(y).flatMap((n) => (get(x, n) === undefined ? [...(k === 'properties' ? [n] : []), ...this.declared(get(y, n))] : this.grown(get(x, n), get(y, n))));
    });
  }

  /** Changes a copy of the schema in one to three places. Returns it with the names of the properties it added. */
  edit(old) {
    const { r } = this;
    const doc = JSON.parse(JSON.stringify(old));
    const news = (before, after) => { added.push(...this.grown(before, after)); if (JSON.stringify(after).includes('ef":"#')) added.push(...this.declared(doc)); };
    const added = [];
    const kinds = [];
    const times = r.weighted([[13, 1], [5, 2], [2, 3]]);
    for (let i = 0; i < times; i++) {
      const places = this.places(doc).filter((p) => typeof p.s === 'object');
      // Most of the time where the most keywords meet.
      const { s } = r.weighted(places.map((p) => [1 + 3 * Math.max(0, Object.keys(p.s).filter((k) => !k.startsWith('$')).length - 1), p]));
      const kind = r.weighted([[60, 'add a property'], [5, 'remove a property'], [8, 'new value for a keyword'], [6, 'remove a keyword'], [6, 'add a keyword'], [5, 'annotate'], [5, 'widen'], [4, 'add a branch'], [2, 'shuffle'], [3, 'behind a reference'], [2, 'const or enum'], [3, 'annotate far away'], [3, 'replace']]);
      kinds.push(kind);
      const at = Object.keys(s).filter((k) => !['$schema', '$id', '$defs', '$anchor', '$dynamicAnchor'].includes(k));
      const def = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
      if (kind === 'add a property') {
        if (typeof s.properties !== 'object' || s.properties === null) s.properties = {};
        const n = this.name();
        if (Object.hasOwn(s.properties, n)) continue;
        // Often the same as something the file already has: a comparison is easiest to fool when things are equal.
        const v = r.chance(0.4) ? JSON.parse(JSON.stringify(r.pick(places).s, (k, x) => (k === '$defs' || k === '$schema' || k === '$id' || k === '$anchor' || k === '$dynamicAnchor' ? undefined : x))) : this.schema(r.int(2));
        def(s.properties, n, v);
        added.push(n, ...this.declared(v));
        if (r.chance(0.04)) s.required = [...new Set([...(Array.isArray(s.required) ? s.required : []), n])];
      } else if (kind === 'remove a property') { if (s.properties) delete s.properties[r.pick(Object.keys(s.properties)) ?? '-']; }
      else if (kind === 'new value for a keyword') { if (at.length) { const k = r.pick(at); const v = DRAFTS[this.draft].keywords.includes(k) ? this.keyword(k, 1) : this.scalar(); if (v !== undefined) { news({ [k]: s[k] }, { [k]: v }); s[k] = v; } } }
      else if (kind === 'remove a keyword') { if (at.length) delete s[r.pick(at)]; }
      else if (kind === 'add a keyword') { const k = r.pick(this.keywords); if (!Object.hasOwn(s, k)) { const v = this.keyword(k, 1); if (v !== undefined) { news({}, { [k]: v }); s[k] = v; } } }
      else if (kind.startsWith('annotate')) s[r.pick(['title', 'description', '$comment', 'examples', 'default', 'x-taplo', 'deprecated'])] = r.pick([1, 'new', ['new']]);
      else if (kind === 'widen') {
        for (const k of r.some(at, at.length)) {
          if (['minimum', 'minLength', 'minItems', 'minProperties', 'exclusiveMinimum'].includes(k) && typeof s[k] === 'number') { s[k] -= 1; if (s[k] < 0 && k !== 'minimum' && k !== 'exclusiveMinimum') s[k] = 0; break; }
          if (['maximum', 'maxLength', 'maxItems', 'maxProperties', 'exclusiveMaximum'].includes(k) && typeof s[k] === 'number') { s[k] += 1; break; }
          if (k === 'type') { const t = [...new Set([s.type, this.type()].flat())]; s.type = t.includes('number') ? t.filter((x) => x !== 'integer') : t; break; }
          if (k === 'enum' && Array.isArray(s.enum)) { const v = this.value(1); if (!s.enum.some((x) => JSON.stringify(x) === JSON.stringify(v))) s.enum.push(v); break; }
          if (k === 'required' && Array.isArray(s.required)) { s.required.pop(); break; }
          if (k === 'additionalProperties' && s[k] === false) { s[k] = true; break; }
        }
      } else if (kind === 'add a branch') { const k = ['anyOf', 'allOf', 'oneOf'].find((x) => Array.isArray(s[x])); if (k) { const v = this.schema(1); news({}, v); s[k].push(v); } }
      else if (kind === 'shuffle') { for (const k of ['anyOf', 'allOf', 'oneOf', 'enum', 'required']) if (Array.isArray(s[k])) s[k].reverse(); }
      else if (kind === 'behind a reference') { const p = r.pick(places); if (p.owner && doc.$defs) { const name = `Moved${i || ''}`; doc.$defs[name] = p.s; p.owner[p.key] = { $ref: `#/$defs/${name}` }; } }
      else if (kind === 'const or enum') { if (Object.hasOwn(s, 'const')) { s.enum = [s.const]; delete s.const; } else if (Array.isArray(s.enum) && s.enum.length === 1) { s.const = s.enum[0]; delete s.enum; } }
      else if (kind === 'replace') { const p = r.pick(places); if (p.owner) { const v = this.schema(1); news(p.s, v); def(p.owner, p.key, v); } }
    }
    return { now: doc, added, kinds };
  }

  /* Data */

  /** Data the schema may accept: made from what it says, and from what it says nothing about. */
  data(root, s = root, depth = 4) {
    const { r } = this;
    if (typeof s !== 'object' || s === null || depth <= 0) return this.value(1);
    const target = typeof s.$ref === 'string' ? this.find(root, s.$ref) : undefined;
    if (target && r.chance(0.6)) return this.mix(this.data(root, target, depth - 1), () => this.data(root, { ...s, $ref: undefined }, depth - 1));
    if (Object.hasOwn(s, 'const') && r.chance(0.85)) return structuredClone(s.const);
    if (Array.isArray(s.enum) && s.enum.length > 0 && r.chance(0.85)) return structuredClone(r.pick(s.enum));
    const list = (k) => (Array.isArray(s[k]) ? s[k] : []);
    const beside = [...list('allOf'), ...r.some(list('anyOf'), 1), ...r.some(list('oneOf'), 1), ...['if', 'then', 'else', 'not'].filter((k) => Object.hasOwn(s, k) && r.chance(0.4)).map((k) => s[k]), ...Object.values(s.dependentSchemas ?? {}).filter(() => r.chance(0.4))].filter((x) => typeof x === 'object' && !Array.isArray(x));
    const types = [s.type].flat().filter((t) => typeof t === 'string');
    const arrays = ['items', 'prefixItems', 'contains', 'unevaluatedItems', 'additionalItems', 'minItems', 'maxItems', 'uniqueItems'].some((k) => Object.hasOwn(s, k));
    const objects = ['properties', 'additionalProperties', 'patternProperties', 'required', 'unevaluatedProperties', 'propertyNames'].some((k) => Object.hasOwn(s, k));
    const type = types.length > 0 && r.chance(0.95) ? r.pick(types) : objects && (!arrays || r.chance(0.6)) ? 'object' : arrays ? 'array' : beside.length > 0 && r.chance(0.8) ? 'beside' : undefined;
    if (type === 'beside') return this.data(root, r.pick(beside), depth - 1);
    if (type === 'string') return r.pick(['x', 'xy', 'long text', '']);
    if (type === 'integer') return r.pick([5, 0, 12, -1, 4]);
    if (type === 'number') return r.pick([5, 1.5, 0, 12]);
    if (type === 'boolean') return r.chance(0.5);
    if (type === 'null') return null;
    if (type === 'array') {
      const one = (i) => { const from = [s.prefixItems?.[i], Array.isArray(s.items) ? (s.items[i] ?? s.additionalItems) : s.items, s.unevaluatedItems, s.contains].filter((x) => typeof x === 'object'); return from.length > 0 && r.chance(0.85) ? this.data(root, r.pick(from), depth - 1) : this.value(1); };
      return Array.from({ length: r.weighted([[1, 0], [4, 1], [3, 2], [1, 3]]) }, (_, i) => one(i));
    }
    if (type !== 'object') return this.value(2);
    const entries = [];
    const props = s.properties ?? {};
    const others = [s.additionalProperties, s.unevaluatedProperties, ...Object.values(s.patternProperties ?? {})].filter((x) => typeof x === 'object');
    const need = new Set([...(Array.isArray(s.required) ? s.required : [])]);
    for (const n of new Set([...need, ...Object.keys(props), ...this.names])) {
      const own = Object.hasOwn(props, n) ? Object.getOwnPropertyDescriptor(props, n).value : undefined;
      if (!need.has(n) && !r.chance(own === undefined ? 0.4 : 0.55)) continue;
      entries.push([n, own !== undefined && r.chance(0.9) ? this.data(root, own, depth - 1) : others.length > 0 && r.chance(0.7) ? this.data(root, r.pick(others), depth - 1) : this.value(2)]);
    }
    let out = this.build(entries);
    for (const b of beside) if (r.chance(0.6)) out = this.mix(out, () => this.data(root, b, depth - 1));
    return out;
  }

  mix(a, other) {
    const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
    const b = other();
    return isObj(a) && isObj(b) ? this.build([...Object.entries(a), ...Object.entries(b)]) : this.r.chance(0.7) ? a : b;
  }

  find(root, ref) {
    if (ref === '#') return root;
    const m = /^#\/\$defs\/(\w+)$/.exec(ref);
    return m ? root.$defs?.[m[1]] : undefined;
  }
}
