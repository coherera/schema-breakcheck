import { describe, expect, it } from 'vitest';
import { diffJsonSchema, summarize, type Change } from '../src/index.js';

type S = Record<string, unknown>;
const brief = (cs: Change[]): string[] => cs.map((c) => `${c.rule} ${c.pointer}`.trim()).sort();
const diff = (a: unknown, b: unknown): string[] => brief(diffJsonSchema(a, b, { file: 'a.schema.json' }));
const props = (p: S, more: S = {}): S => ({ type: 'object', properties: p, ...more });
const str = { type: 'string' };

/** rule, old, new, expected */
export const cases: [string, unknown, unknown, string[]][] = [
  ['JS001 removed property', props({ a: str, b: str }), props({ a: str }), ['JS001 /properties/b']],
  ['JS002 optional property', props({ a: str }), props({ a: str, b: str }), ['JS002 /properties/b']],
  ['JS003 existing property', props({ a: str }), props({ a: str }, { required: ['a'] }), ['JS003 /required']],
  ['JS003 new property', props({}), props({ a: str }, { required: ['a'] }), ['JS003 /required']],
  ['JS004 no longer required', props({ a: str }, { required: ['a'] }), props({ a: str }), ['JS004 /required']],
  ['JS005 member lost', { type: ['string', 'null'] }, str, ['JS005 /type']],
  ['JS005 number to integer', { type: 'number' }, { type: 'integer' }, ['JS005 /type']],
  ['JS005 type added', {}, str, ['JS005 /type']],
  ['JS005 lost and gained', str, { type: 'integer' }, ['JS005 /type']],
  ['JS005 schema becomes false', props({ a: str }), props({ a: false }), ['JS005 /properties/a']],
  ['JS006 member gained', str, { type: ['string', 'null'] }, ['JS006 /type']],
  ['JS006 integer to number', { type: 'integer' }, { type: 'number' }, ['JS006 /type']],
  ['JS006 type removed', str, {}, ['JS006 /type']],
  ['JS007 value removed', { enum: ['a', 'b'] }, { enum: ['b'] }, ['JS007 /enum']],
  ['JS007 enum added', {}, { enum: ['b'] }, ['JS007 /enum']],
  ['JS007 const added', {}, { const: null }, ['JS007 /const']],
  ['JS007 const changed', { const: 1 }, { const: 2 }, ['JS007 /const']],
  ['JS008 value added', { enum: ['a'] }, { enum: ['b', 'a'] }, ['JS008 /enum']],
  ['JS008 enum removed', { enum: ['a'] }, {}, ['JS008 /enum']],
  ['JS008 const removed', { const: 1 }, {}, ['JS008 /const']],
  ...['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties'].flatMap((k): [string, S, S, string[]][] => [
    [`JS009 ${k} higher`, { [k]: 1 }, { [k]: 2 }, [`JS009 /${k}`]],
    [`JS009 ${k} added`, {}, { [k]: 2 }, [`JS009 /${k}`]],
    [`JS010 ${k} lower`, { [k]: 2 }, { [k]: 1 }, [`JS010 /${k}`]],
    [`JS010 ${k} removed`, { [k]: 2 }, {}, [`JS010 /${k}`]],
  ]),
  ...['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties'].flatMap((k): [string, S, S, string[]][] => [
    [`JS009 ${k} lower`, { [k]: 2 }, { [k]: 0 }, [`JS009 /${k}`]],
    [`JS009 ${k} added`, {}, { [k]: 0 }, [`JS009 /${k}`]],
    [`JS010 ${k} higher`, { [k]: 0 }, { [k]: 1 }, [`JS010 /${k}`]],
    [`JS010 ${k} removed`, { [k]: 0 }, {}, [`JS010 /${k}`]],
  ]),
  ['JS009 uniqueItems on', { uniqueItems: false }, { uniqueItems: true }, ['JS009 /uniqueItems']],
  ['JS010 uniqueItems off', { uniqueItems: true }, {}, ['JS010 /uniqueItems']],
  ['JS011 pattern added', {}, { pattern: 'a' }, ['JS011 /pattern']],
  ['JS011 multipleOf changed', { multipleOf: 10 }, { multipleOf: 5 }, ['JS011 /multipleOf']],
  ['JS012 pattern removed', { pattern: 'a' }, {}, ['JS012 /pattern']],
  ['JS013 format added', {}, { format: 'email' }, ['JS013 /format']],
  ['JS013 format removed', { format: 'email' }, {}, ['JS013 /format']],
  ['JS014 closed', {}, { additionalProperties: false }, ['JS014 /additionalProperties']],
  ['JS014 schema to false', { additionalProperties: str }, { additionalProperties: false }, ['JS014 /additionalProperties']],
  ['JS014 true to schema', { additionalProperties: true }, { additionalProperties: str }, ['JS014 /additionalProperties']],
  ['JS015 opened', { additionalProperties: false }, {}, ['JS015 /additionalProperties']],
  ['JS015 false to schema', { additionalProperties: false }, { additionalProperties: str }, ['JS015 /additionalProperties']],
  ['JS016 file removed', {}, undefined, ['JS016']],
  ...['title', 'description', 'examples', 'default', '$comment', 'deprecated', 'readOnly', 'writeOnly', 'markdownDescription', 'x-taplo', 'x-intellij-html-description', 'x-tombi-toml-version'].map((k): [string, S, S, string[]] => [`JS017 ${k}`, { [k]: 'x' }, { [k]: 'y' }, [`JS017 /${k}`]]),
  ...['allOf', 'oneOf', 'prefixItems'].map((k): [string, S, S, string[]] => [`JS900 ${k}`, { [k]: [str] }, { [k]: [str, {}] }, [`JS900 /${k}`]]),
  ...['not', 'if', 'then', 'else', 'propertyNames', 'contains', 'unevaluatedProperties', 'unevaluatedItems'].map((k): [string, S, S, string[]] => [`JS900 ${k}`, { [k]: str }, { [k]: { type: 'string', title: 'x' } }, [`JS900 /${k}`]]),
  ['JS900 dependentSchemas', { dependentSchemas: { a: str } }, { dependentSchemas: { a: {} } }, ['JS900 /dependentSchemas']],
  ['JS900 dependentRequired', {}, { dependentRequired: { a: ['b'] } }, ['JS900 /dependentRequired']],
  ['JS900 unlisted keyword', { thing: 1 }, { thing: 2 }, ['JS900 /thing']],
  ['JS900 x- of nobody the tool knows', { 'x-thing': 1 }, { 'x-thing': 2 }, ['JS900 /x-thing']],
  ['JS900 x-kubernetes-', { 'x-kubernetes-validations': 1 }, { 'x-kubernetes-validations': 2 }, ['JS900 /x-kubernetes-validations']],
  ['JS900 tuple items', { items: [str] }, { items: [str, str] }, ['JS900 /items']],
  ['JS901 remote $ref text', props({ a: { $ref: 'https://x.test/a' } }), props({ a: { $ref: 'https://x.test/b' } }), ['JS901 /properties/a/$ref']],
  ['JS903 boolean changed', { minimum: 1, exclusiveMinimum: true }, { minimum: 1 }, ['JS903 /exclusiveMinimum']],
  ['JS903 its limit changed', { maximum: 1, exclusiveMaximum: true }, { maximum: 2, exclusiveMaximum: true }, ['JS903 /exclusiveMaximum']],
];

describe('JSON Schema rules', () => {
  it.each(cases)('%s', (_name, a, b, want) => expect(diff(a, b)).toEqual(want));

  it.each<[string, unknown, unknown]>([
    ['key order', { type: 'string', allOf: [{ a: 1, b: 2 }] }, { allOf: [{ b: 2, a: 1 }], type: 'string' }],
    ['defaults written out', {}, { additionalProperties: true, uniqueItems: false, minLength: 0, required: [] }],
    ['integer next to number', { type: ['integer', 'number'] }, { type: 'number' }],
    ['unchanged remote $ref', { $ref: 'https://x.test/a' }, { $ref: 'https://x.test/a' }],
    ['unchanged draft 4 boolean', { minimum: 1, exclusiveMinimum: true }, { exclusiveMinimum: true, minimum: 1 }],
    ['repeated booleans in allOf', { allOf: [true, true] }, { allOf: [true, true] }],
  ])('no change: %s', (_name, a, b) => expect(diff(a, b)).toEqual([]));

  it('applies inside items and additionalProperties', () => {
    expect(diff({ items: props({ a: str }) }, { items: props({}) })).toEqual(['JS001 /items/properties/a']);
    expect(diff({ additionalProperties: { maxLength: 3 } }, { additionalProperties: { maxLength: 2 } })).toEqual(['JS009 /additionalProperties/maxLength']);
    expect(diff({}, { items: str })).toEqual(['JS005 /items/type']);
  });

  it('judges a new property against the rule that covered it before', () => {
    expect(diff(props({}, { additionalProperties: str }), props({ a: { type: 'integer' } }, { additionalProperties: str }))).toEqual(['JS005 /properties/a/type']);
    expect(diff({ required: ['a'] }, { required: ['a'], properties: { a: str } })).toEqual(['JS005 /properties/a/type']);
    expect(diff(props({}), props({ a: false }))).toEqual(['JS005 /properties/a']);
  });

  it('handles names that exist on Object.prototype', () => {
    expect(diff(props({}), props({ constructor: str, toString: str }))).toEqual(['JS002 /properties/constructor', 'JS002 /properties/toString']);
    const proto = JSON.parse('{"properties":{"__proto__":{"type":"string"}}}') as unknown;
    expect(diff(proto, { properties: {} })).toEqual(['JS001 /properties/__proto__']);
  });

  it('escapes pointers', () => expect(diff(props({ 'a/b~c': str }), props({}))).toEqual(['JS001 /properties/a~1b~0c']));
});

describe('patternProperties and combinators', () => {
  const result = (a: unknown, b: unknown): string[] => diffJsonSchema(a, b).map((c) => `${c.rule} ${c.class} ${c.pointer}`).sort();
  const closed = { additionalProperties: false };
  const pat = (p: S, more: S = {}): S => ({ patternProperties: p, ...more });

  it('JS018 patternProperties', () => {
    expect(result(pat({ '^a': str }), pat({ '^a': { type: 'null' } }))).toEqual(['JS005 breaking /patternProperties/^a/type']);
    expect(result(pat({ '^a': props({}) }), pat({ '^a': props({ b: str }) }))).toEqual(['JS002 safe /patternProperties/^a/properties/b']);
    expect(result({}, pat({ '^a': str }))).toEqual(['JS018 breaking /patternProperties/^a']);
    expect(result(pat({ '^a': str }), {})).toEqual(['JS018 warning /patternProperties/^a']);
    expect(result(pat({ '^a': str }, closed), closed)).toEqual(['JS018 breaking /patternProperties/^a']);
    expect(result(pat({ '^a': str }, { additionalProperties: str }), { additionalProperties: str })).toEqual(['JS018 breaking /patternProperties/^a']);
  });
  it('judges a new property against the pattern that covered it', () => {
    const p = pat({ '^x': { type: ['string', 'integer'] } });
    expect(result(p, { ...p, properties: { x1: str } })).toEqual(['JS005 breaking /properties/x1/type']);
    // Whether the pattern has the name or not, it tells some names from others.
    expect(result(p, { ...p, properties: { a: str } })).toEqual(['JS900 unknown /properties/a']);
    expect(result({ ...p, ...closed }, { ...p, ...closed, properties: { a: str } })).toEqual(['JS002 safe /properties/a']);
    // A pattern that could take very long to match is not run.
    const slow = pat({ '^(a+)+$': { type: ['string', 'integer'] } });
    expect(result(slow, { ...slow, properties: { [`${'a'.repeat(60)}!`]: str } }).map((x) => x.split(' ')[0])).toEqual(['JS900']);
  });
  it('JS019 branches only added to anyOf', () => {
    expect(result({ anyOf: [str] }, { anyOf: [{ type: 'null' }, str] })).toEqual(['JS019 warning /anyOf']);
    expect(result({ anyOf: [str] }, { anyOf: [{ type: 'null' }, { type: 'integer' }] })).toEqual(['JS900 unknown /anyOf']);
    expect(result({ anyOf: [str, {}] }, { anyOf: [str] })).toEqual(['JS900 unknown /anyOf']);
    expect(result({}, { anyOf: [str] })).toEqual(['JS900 unknown /anyOf']);
  });
  it('JS020 exactly one branch differs', () => {
    const num = { type: 'integer' };
    const wide = { type: 'number' };
    for (const k of ['anyOf', 'allOf']) {
      expect(result({ [k]: [str, num] }, { [k]: [str, wide] })).toEqual([`JS020 warning /${k}/1/type`]);
      expect(result({ [k]: [str, wide] }, { [k]: [str, num] })).toEqual([`JS900 unknown /${k}`]);
      expect(result({ [k]: [str, num] }, { [k]: [{}, wide] })).toEqual([`JS900 unknown /${k}`]);
      expect(result({ [k]: [props({}, closed)] }, { [k]: [props({ a: str }, closed)] })).toEqual([`JS020 safe /${k}/0/properties/a`]);
    }
    for (const k of ['anyOf', 'allOf', 'oneOf']) expect(result({ [k]: [str, { title: 'a' }] }, { [k]: [str, { title: 'b' }] })).toEqual([`JS020 safe /${k}/1/title`]);
    expect(result({ oneOf: [str, num] }, { oneOf: [str, wide] })).toEqual(['JS900 unknown /oneOf']);
  });
  it('oneOf: a branch that accepts more can make data match twice', () => {
    // {"a":1,"b":1} matched only the second branch, and matches both now.
    const second = { required: ['b'] };
    expect(result({ oneOf: [props({ a: {} }, closed), second] }, { oneOf: [props({ a: {}, b: {} }, closed), second] })).toEqual(['JS900 unknown /oneOf']);
    // The same through recursion: the branch refers to the root, which accepts more now.
    const s = (t: unknown): S => ({ type: t, oneOf: [{ items: { $ref: '#' } }, { maxItems: 0 }] });
    expect(summarize(diffJsonSchema(s(['array', 'string']), s(['array', 'string', 'null']))).class).toBe('unknown');
  });
  it('a new property that another part of the schema already declares is not safe', () => {
    const b = props({ b: { type: ['string', 'integer'] } });
    const bad = (x: unknown, y: unknown): void => expect(summarize(diffJsonSchema(x, y)).class).toBe('unknown');
    bad({ ...b, allOf: [props({})] }, { ...b, allOf: [props({ b: str })] });
    bad({ allOf: [b], properties: {} }, { allOf: [b], properties: { b: str } });
    bad({ allOf: [b, props({})] }, { allOf: [b, props({ b: str })] });
    bad({ properties: { o: b }, allOf: [{ properties: { o: props({}) } }] }, { properties: { o: b }, allOf: [{ properties: { o: props({ b: str }) } }] });
    const ref = (base: S): S => ({ $ref: '#/$defs/base', properties: b.properties, $defs: { base } });
    bad(ref(props({ a: str })), ref(props({ a: str, b: str })));
    // Alternatives do not count: data that only the changed branch accepts does not meet their declarations.
    expect(result({ anyOf: [props({ a: str }), b] }, { anyOf: [props({ a: str, b: str }), b] })).toEqual(['JS020 safe /anyOf/0/properties/b']);
  });
  it('removing what unevaluatedProperties or unevaluatedItems relied on is not a loosening', () => {
    const u = { unevaluatedProperties: false };
    const bad = (x: unknown, y: unknown): void => expect(summarize(diffJsonSchema(x, y)).class).toBe('unknown');
    bad({ ...u, ...pat({ '^a': {} }) }, u);
    bad({ ...u, additionalProperties: true }, u);
    bad({ ...u, allOf: [{ additionalProperties: str }] }, { ...u, allOf: [{}] });
    bad({ unevaluatedItems: false, items: {} }, { unevaluatedItems: false });
  });
  describe('a property or an item that only a keyword beside it judged', () => {
    const D = 'https://json-schema.org/draft/2020-12/schema';
    const int = { type: 'integer' };
    const add = (more: S, note: unknown = int): string[] => result({ $schema: D, ...props({ id: str }), ...more }, { $schema: D, ...props({ id: str, note }), ...more });
    const at = '/properties/note';

    it('is compared with unevaluatedProperties, as with additionalProperties', () => {
      for (const k of ['additionalProperties', 'unevaluatedProperties']) {
        expect(add({ [k]: str })).toEqual([`JS005 breaking ${at}/type`]);
        expect(add({ [k]: str }, { type: 'string', maxLength: 3 })).toEqual([`JS009 breaking ${at}/maxLength`]);
        for (const [v, note] of [[str, str], [false, int], [false, false]]) expect(add({ [k]: v }, note)).toEqual([`JS002 safe ${at}`]);
        for (const v of [true, {}]) expect(add({ [k]: v })).toEqual([`${k === 'additionalProperties' ? 'JS002 safe' : 'JS900 unknown'} ${at}`]);
      }
    });
    it('also without $schema', () => {
      const s = (p: S): S => ({ properties: p, unevaluatedProperties: str });
      expect(result(s({}), s({ note: int }))).toEqual([`JS005 breaking ${at}/type`]);
    });
    it('is unknown when something else may have evaluated it', () => {
      const unknown = [`JS900 unknown ${at}`];
      const u = { unevaluatedProperties: str };
      const no = { unevaluatedProperties: false };
      expect(add({ ...u, allOf: [props({ other: int })] })).toEqual(unknown);
      expect(add({ ...u, $ref: '#/$defs/base', $defs: { base: props({ other: int }) } })).toEqual(unknown);
      expect(add({ ...no, allOf: [props({ other: int })] })).toEqual(unknown);
      // A keyword the tool does not know may evaluate properties too.
      expect(add({ ...no, madeUp: 1 })).toEqual(unknown);
      expect(add({ ...no, allOf: [{ additionalProperties: true }] })).toEqual(unknown);
      expect(add({ ...no, allOf: [{ patternProperties: { '^n': {} } }] })).toEqual(unknown);
      expect(add({ ...no, $ref: 'https://example.com/not-here.json' })).toEqual(unknown);
      expect(add({ ...no, $dynamicRef: '#other', $defs: { x: { $dynamicAnchor: 'other' } } })).toEqual(unknown);
      expect(add({ ...u, $schema: 'http://json-schema.org/draft-07/schema#' })).toEqual(unknown);
    });
    it('is unknown when the schema names it in another keyword, or says which undeclared names there may be', () => {
      const unknown = [`JS900 unknown ${at}`];
      for (const more of [{ propertyNames: { enum: ['id', 'note'] } }, { propertyNames: { maxLength: 9 } }, { allOf: [{ propertyNames: { maxLength: 9 } }] }, { not: { required: ['note'] } }, { enum: [{ note: 'x' }, {}] }, { const: { note: 'x' } }, { dependentRequired: { id: ['note'] } }, { dependentRequired: { id: ['other'] } }, { propertyNames: true }, { minProperties: 2 }, { maxProperties: 3 }, { enum: ['a'] }]) expect(add(more)).toEqual(unknown);
      expect(add({ propertyNames: { maxLength: 9 }, additionalProperties: false })).toEqual([`JS002 safe ${at}`]);
      expect(add({ minProperties: 2, additionalProperties: false })).toEqual([`JS002 safe ${at}`]);
    });
    it('in items, is compared with unevaluatedItems, and is unknown when contains names it', () => {
      const items = (old: S, now: S, more: S): string[] => result({ $schema: D, ...old, ...more }, { $schema: D, ...now, ...more });
      const [note, typed] = [{ properties: { note: int } }, { properties: { note: str } }];
      expect(items({}, { items: note }, { unevaluatedItems: typed })).toEqual(['JS005 breaking /items/properties/note/type']);
      expect(items({}, { items: str }, { unevaluatedItems: str })).toEqual([]);
      expect(items({}, { items: str }, { unevaluatedItems: false })).toEqual(['JS006 warning /items']);
      expect(items({}, { items: str }, { unevaluatedItems: str, contains: int })).toEqual(['JS900 unknown /items']);
      expect(items({}, { items: note }, { contains: typed })).toEqual(['JS900 unknown /items/properties/note']);
      expect(items({ items: {} }, { items: note }, { contains: typed })).toEqual(['JS900 unknown /items/properties/note']);
      expect(items({ items: {} }, { items: note }, { unevaluatedItems: typed })).toEqual(['JS002 safe /items/properties/note']);
    });
    it('in a property that a pattern in the same schema also covers', () => {
      const old = (p: S): S => props({ o: props(p) }, { patternProperties: { '^o': props({ note: str }) } });
      expect(result(old({}), old({ note: int }))).toEqual(['JS900 unknown /properties/o/properties/note']);
    });
    it('additionalProperties added beside unevaluatedProperties is compared with it', () => {
      const both = (u: unknown, more: S = {}): string[] => result({ $schema: D, unevaluatedProperties: u, ...more }, { $schema: D, unevaluatedProperties: u, additionalProperties: str, ...more });
      expect(both(false)).toEqual(['JS015 warning /additionalProperties']);
      expect(both(str)).toEqual([]);
      expect(both(int)).toEqual(['JS005 breaking /additionalProperties/type']);
      expect(both(true)).toEqual(['JS014 breaking /additionalProperties']);
      expect(both(false, { allOf: [props({ a: int })] })).toEqual(['JS900 unknown /additionalProperties']);
    });
  });
  it('JS900 a keyword that moved into or out of a combinator', () => {
    const before = { type: ['array', 'object'], items: props({ a: str, b: str }, { required: ['a'] }), maxProperties: 0 };
    const after = { anyOf: [{ type: 'array', items: before.items }, { type: 'object', maxProperties: 0 }] };
    for (const [x, y] of [[before, after], [after, before]]) {
      const got = diffJsonSchema(x, y);
      expect(new Set(got.map((c) => c.rule))).toEqual(new Set(['JS900']));
      expect(got.map((c) => c.pointer).sort()).toEqual(['/anyOf', '/items', '/maxProperties', '/type']);
    }
    expect(result(props({ a: str, b: str }), { ...props({ a: str }), allOf: [props({ b: str })] })).toEqual(['JS900 unknown /allOf', 'JS900 unknown /properties/b']);
    expect(result({ required: ['a', 'b'] }, { required: ['a'], anyOf: [{ required: ['b'] }] })).toEqual(['JS900 unknown /anyOf', 'JS900 unknown /required']);
    // A removal that has nothing to do with the combinator stays breaking.
    expect(result({ ...props({ a: str }), anyOf: [str] }, { ...props({}), anyOf: [str, {}] })).toEqual(['JS001 breaking /properties/a', 'JS019 warning /anyOf']);
  });
});

describe('$ref', () => {
  const withDef = (def: unknown, use: unknown = { $ref: '#/$defs/d' }): S => ({ properties: { a: use }, $defs: { d: def } });

  it('reports a shared definition at each place it is used', () => {
    const two = (def: S): S => ({ properties: { a: { $ref: '#/$defs/d' }, b: { $ref: '#/$defs/d' } }, $defs: { d: def } });
    expect(diff(two({ type: 'string' }), two({ type: 'null' }))).toEqual(['JS005 /properties/a/type', 'JS005 /properties/b/type']);
  });
  it('moving a schema behind a $ref, or renaming the definition, is no change', () => {
    expect(diff({ properties: { a: str } }, withDef(str))).toEqual([]);
    expect(diff(withDef(str), { properties: { a: { $ref: '#/definitions/e' } }, definitions: { e: str } })).toEqual([]);
    expect(diff({ allOf: [str] }, { allOf: [{ $ref: '#/$defs/d' }], $defs: { d: str } })).toEqual([]);
  });
  it('sees a definition change behind allOf', () => {
    const s = (def: S): S => ({ allOf: [{ $ref: '#/$defs/d' }], $defs: { d: def } });
    expect(diff(s(str), s({ type: 'null' }))).toEqual(['JS900 /allOf']);
  });
  it('ends on recursion and still finds the change', () => {
    const tree = (value: S): S => ({ $ref: '#/$defs/node', $defs: { node: { type: 'object', properties: { value, kids: { type: 'array', items: { $ref: '#/$defs/node' } } } } } });
    expect(diff(tree(str), tree(str))).toEqual([]);
    expect(diff(tree(str), tree({ type: 'integer' }))).toEqual(['JS005 /properties/kids/items/properties/value/type', 'JS005 /properties/value/type']);
    expect(diff({ $ref: '#' }, { $ref: '#' })).toEqual([]);
    const mutual = (t: string): S => ({ $ref: '#/$defs/a', $defs: { a: { properties: { b: { $ref: '#/$defs/b' } } }, b: { properties: { a: { $ref: '#/$defs/a' }, t: { type: t } } } } });
    expect(diff(mutual('string'), mutual('null'))).toEqual(['JS005 /properties/b/properties/t/type']);
  });
  it('does not blow up on definitions that double at each level', () => {
    const s = (leaf: string): S => {
      const $defs: S = { n0: { type: leaf } };
      for (let i = 1; i <= 40; i++) $defs[`n${i}`] = { properties: { l: { $ref: `#/$defs/n${i - 1}` }, r: { $ref: `#/$defs/n${i - 1}` } } };
      return { $ref: '#/$defs/n40', $defs };
    };
    expect(diff(s('string'), s('string'))).toEqual([]);
    expect(summarize(diffJsonSchema(s('string'), s('null'))).class).toBe('breaking');
  });
  it('walks a large shared graph once, not once per anyOf', () => {
    const n = 2000;
    const range = Array.from({ length: n }, (_, i) => i);
    const s = (title: string): S => ({
      title,
      properties: Object.fromEntries(range.map((i) => [`p${i}`, { anyOf: [{ $ref: '#/$defs/n0' }, { const: i }] }])),
      $defs: Object.fromEntries(range.map((i) => [`n${i}`, { anyOf: [{ $ref: `#/$defs/n${(2 * i + 1) % n}` }, { $ref: `#/$defs/n${(2 * i + 2) % n}` }] }])),
    });
    const start = performance.now();
    expect(diff(s('a'), s('b'))).toEqual(['JS017 /title']);
    expect(performance.now() - start).toBeLessThan(3_000);
  });
  it('a $ref that only leads back to itself is not equal to a schema', () => {
    const loop = { p: { $ref: '#/$defs/q' }, q: { $ref: '#/$defs/p' } };
    expect(diff({ allOf: [str], $defs: loop }, { allOf: [{ $ref: '#/$defs/p' }], $defs: loop })).toEqual(['JS900 /allOf']);
    expect(diff({ allOf: [{ $ref: '#/$defs/p' }], $defs: loop }, { allOf: [str], $defs: loop })).toEqual(['JS900 /allOf']);
    expect(diff({ title: 'a', allOf: [{ $ref: '#/$defs/p' }], $defs: loop }, { title: 'b', allOf: [{ $ref: '#/$defs/p' }], $defs: loop })).toEqual(['JS017 /title']);
  });
  it('an unchanged schema is no change, also when it is too deep to walk', () => {
    const n = 20_000;
    const s = (): S => ({ $ref: '#/$defs/n0', $defs: Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, { items: { $ref: `#/$defs/n${(i + 1) % n}` } }])) });
    expect(diff(s(), s())).toEqual([]);
  });
  it('resolves relative files in their own revision', () => {
    const asked: string[] = [];
    const s = { properties: { a: { $ref: '../common/b.json#/$defs/x' } } };
    const changes = diffJsonSchema(s, s, {
      file: 'api/a.schema.json',
      resolveOld: (p, from) => (asked.push(`${p} < ${from}`), { $defs: { x: { $ref: 'c.json' } } }),
      resolveNew: (p) => (p === 'common/b.json' ? { $defs: { x: str } } : undefined),
    });
    expect(asked).toEqual(['common/b.json < api/a.schema.json', 'common/c.json < common/b.json']);
    expect(changes.map((c) => c.rule)).toContain('JS005');
  });
  it('is unknown when only one revision can resolve it', () => {
    const s = { $ref: 'b.json' };
    expect(brief(diffJsonSchema(s, s, { resolveOld: () => str, resolveNew: () => undefined }))).toEqual(['JS901 /$ref']);
  });
  it('follows $id and $anchor', () => {
    const s = (t: string): S => ({
      $id: 'https://x.test/root.json',
      properties: { a: { $ref: 'https://x.test/root.json#/$defs/x' }, b: { $ref: '#y' }, c: { $ref: 'inner.json#/$defs/z' } },
      $defs: { x: { type: t }, y: { $anchor: 'y', type: t }, i: { $id: 'inner.json', $defs: { z: { type: t } } } },
    });
    expect(diff(s('string'), s('null')).filter((x) => x.startsWith('JS005'))).toEqual(['JS005 /properties/a/type', 'JS005 /properties/b/type', 'JS005 /properties/c/type']);
  });
  it('judges keywords next to a $ref', () => {
    expect(diff(withDef(str), withDef(str, { $ref: '#/$defs/d', maxLength: 3 }))).toEqual(['JS009 /properties/a/maxLength']);
    const draft7 = { $schema: 'http://json-schema.org/draft-07/schema#' };
    expect(diff({ ...draft7, ...withDef(str) }, { ...draft7, ...withDef(str, { $ref: '#/$defs/d', maxLength: 3 }) })).toEqual(['JS900 /properties/a']);
    const extend = (base: S, extra: S): S => ({ $ref: '#/$defs/base', properties: extra, $defs: { base: { properties: base } } });
    expect(diff(extend({ a: str }, { b: str }), extend({}, { b: str }))).toEqual(['JS001 /properties/a']);
    expect(diff(extend({ a: str }, { b: str }), extend({ a: str }, {}))).toEqual(['JS001 /properties/b']);
  });
  it('never calls a change to an unused definition safe, unless it is', () => {
    const lib = (def: unknown): S => ({ $defs: { d: def } });
    expect(diff(lib(str), lib({ type: 'null' }))).toEqual(['JS900 /$defs/d']);
    expect(diff(lib(str), {})).toEqual(['JS900 /$defs/d']);
    expect(diff(lib(props({})), lib(props({ a: str })))).toEqual(['JS002 /$defs/d/properties/a']);
    expect(diff({}, lib(str))).toEqual([]);
  });
  it('compares unused definitions as public when asked, without duplicating used ones or hanging on circles', () => {
    const pub = { file: 'a.schema.json', definitions: 'public' as const };
    // Default stays JS900; public compares unused definitions and reports removals as JS022.
    expect(diffJsonSchema({ $defs: { d: str } }, { $defs: { d: { type: 'integer' } } }, pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS005', '/$defs/d/type', 'breaking']]);
    expect(diffJsonSchema({ $defs: { d: { type: 'integer' } } }, { $defs: { d: { type: 'number' } } }, pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS006', '/$defs/d/type', 'warning']]);
    expect(diffJsonSchema({ $defs: { d: props({}) } }, { $defs: { d: props({ a: str }) } }, pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS002', '/$defs/d/properties/a', 'safe']]);
    expect(diffJsonSchema({ $defs: { d: str } }, {}, pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS022', '/$defs/d', 'breaking']]);
    // A definition moved from $defs to definitions is matched instead of reported removed.
    expect(diffJsonSchema({ $defs: { d: str } }, { definitions: { d: { type: 'integer' } } }, pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS005', '/$defs/d/type', 'breaking']]);
    // A definition used from the root is reported once.
    const used = (t: string): S => ({ properties: { a: { $ref: '#/$defs/d' } }, $defs: { d: { type: t } } });
    expect(diffJsonSchema(used('string'), used('integer'), pub).map((c) => [c.rule, c.pointer])).toEqual([['JS005', '/properties/a/type']]);
    // Definitions referring to each other in a circle terminate cleanly.
    const cycle = (maxLength: number): S => ({
      $defs: {
        a: { type: 'object', properties: { name: { type: 'string', maxLength }, b: { $ref: '#/$defs/b' } } },
        b: { type: 'object', properties: { a: { $ref: '#/$defs/a' } } },
      },
    });
    expect(diffJsonSchema(cycle(10), cycle(5), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS009', '/$defs/a/properties/name/maxLength', 'breaking']]);
    // 200 mutually-referencing unused definitions report one finding each without echo duplication.
    const n = 200;
    const big = (maxLength: number): S => ({
      $defs: Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          `d${i}`,
          { type: 'object', properties: { v: { type: 'string', maxLength }, next: { $ref: `#/$defs/d${(i + 1) % n}` } } },
        ]),
      ),
    });
    const bigRes = diffJsonSchema(big(10), big(5), pub);
    expect(bigRes).toHaveLength(n);
    expect(bigRes.every((c) => c.rule === 'JS009')).toBe(true);
    // Sibling constraint on a $ref site pointing to another unused definition is still checked.
    const withSibling = (minLength: number): S => ({
      $defs: {
        a: { type: 'object', properties: { name: { $ref: '#/$defs/b', minLength } } },
        b: { type: 'string' },
      },
    });
    expect(diffJsonSchema(withSibling(1), withSibling(5), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS009', '/$defs/a/properties/name/minLength', 'breaking']]);
    // Adding a sibling constraint beside a $ref pointing to another unused definition is still checked.
    const noSibling: S = { $defs: { a: { type: 'object', properties: { name: { $ref: '#/$defs/b' } } }, b: { type: 'string' } } };
    expect(diffJsonSchema(noSibling, withSibling(5), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS009', '/$defs/a/properties/name/minLength', 'breaking']]);
    // Overlapping split sibling next to a $ref pointing to another unused definition reports the sibling without duplicating b.
    const splitSibling = (aMin: number, bMin: number): S => ({
      $defs: {
        a: { type: 'object', properties: { name: { $ref: '#/$defs/b', minLength: aMin } } },
        b: { type: 'string', minLength: bMin },
      },
    });
    expect(diffJsonSchema(splitSibling(1, 2), splitSibling(5, 3), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([
      ['JS009', '/$defs/a/properties/name/minLength', 'breaking'],
      ['JS009', '/$defs/b/minLength', 'breaking'],
    ]);
    // Unused alias retargeting from one unused definition to another is still compared.
    const retarget = (target: string): S => ({
      $defs: {
        a: { $ref: `#/$defs/${target}` },
        b: { type: 'string' },
        c: { type: 'integer' },
      },
    });
    expect(diffJsonSchema(retarget('b'), retarget('c'), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS005', '/$defs/a/type', 'breaking']]);
    // Draft-7 ignored sibling changed beside a $ref pointing to another unused definition is still reported.
    const d7Sibling = (maxLength: number): S => ({
      $schema: 'http://json-schema.org/draft-07/schema#',
      $defs: {
        a: { type: 'object', properties: { name: { $ref: '#/$defs/b', maxLength } } },
        b: { type: 'string' },
      },
    });
    expect(diffJsonSchema(d7Sibling(10), d7Sibling(5), pub).map((c) => [c.rule, c.pointer, c.class])).toEqual([['JS900', '/$defs/a/properties/name', 'unknown']]);
    // Rejects unknown definitions modes.
    expect(() => diffJsonSchema({}, {}, { definitions: 'bad' as 'public' })).toThrow(/Unknown definitions mode/);
  });
});

it('summarize puts the most serious class first', () => {
  const c = (rule: string, cls: Change['class']): Change => ({ rule, class: cls, file: '', pointer: '', message: '' });
  expect(summarize([])).toEqual({ class: 'safe', counts: { breaking: 0, unknown: 0, warning: 0, safe: 0 } });
  expect(summarize([c('a', 'warning'), c('b', 'unknown')]).class).toBe('unknown');
  expect(summarize([c('a', 'unknown'), c('b', 'breaking')])).toEqual({ class: 'breaking', counts: { breaking: 1, unknown: 1, warning: 0, safe: 0 } });
});

it('a reference back to the whole schema, inside a keyword that can turn the answer around', () => {
  const says = (key: string, wrap: (s: unknown) => unknown, now: object = { type: ['object', 'integer'] }): string[] => {
    const $schema = `https://json-schema.org/draft/${key === '$recursiveRef' ? '2019-09' : '2020-12'}/schema`;
    const base = { $schema, properties: { o: wrap({ [key]: '#' }) }, type: 'object' };
    return diffJsonSchema(base, { ...base, ...now }).map((c) => c.class);
  };
  for (const key of ['$ref', '$recursiveRef', '$dynamicRef']) {
    for (const wrap of [(s: unknown) => ({ not: s }), (s: unknown) => ({ oneOf: [s, {}] })]) expect(says(key, wrap)).toEqual(['warning', 'unknown']);
    expect(new Set(says(key, (s) => s))).toEqual(new Set(['warning']));
  }
  // The other schema with the anchor changed, and something else uses it too.
  const anchors = (b: object): object => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', properties: { q: { $ref: '#/$defs/b' } }, not: { $dynamicRef: '#x' }, $defs: { a: { $dynamicAnchor: 'x' }, b: { $dynamicAnchor: 'x', ...b } } });
  expect(diffJsonSchema(anchors({ type: 'object' }), anchors({ type: ['object', 'null'] })).map((c) => c.class)).toEqual(['warning', 'unknown']);
});
