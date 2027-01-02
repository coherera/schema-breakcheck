import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffJsonSchema, summarize } from '../src/index.js';
import { conditions } from './fuzz/convention.mjs';
import { fuzz, judges } from './fuzz/run.mjs';
import { ROOT } from './helpers.js';

type S = Record<string, unknown>;

/*
 * Random schemas, judged by ajv: see test/fuzz/run.mjs, which runs as many pairs as you like. Here are a few with fixed
 * seeds, and the mistakes that reviews and that generator found in earlier builds.
 */
describe('random pairs', () => {
  it.each([11, 22, 33])('nothing is called safe that ajv rejects, seed %i', (seed) => {
    const got = fuzz({ diffJsonSchema, summarize }, { pairs: 5000, seed, show: 3 });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    // Enough pairs in which something breaks by the convention, or the run shows nothing.
    expect(got.judged).toBeGreaterThan(1500);
    expect(got.broke).toBeGreaterThan(50);
  });
  it('nothing is called safe that ajv rejects with definitions: public', () => {
    const got = fuzz({ diffJsonSchema, summarize }, { pairs: 3000, seed: 44, show: 3, definitions: 'public' });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    expect(got.judged).toBeGreaterThan(800);
  });
  it('a tool that calls what it does not know safe is caught', () => {
    const careless = ((o, n) => diffJsonSchema(o, n).filter((c) => c.class !== 'unknown')) as typeof diffJsonSchema;
    expect(fuzz({ diffJsonSchema: careless, summarize }, { pairs: 5000, seed: 11, show: 0 }).wrong).toBeGreaterThan(20);
  });
});

it('the convention is read from docs/RULES.md', () => {
  const text = readFileSync(join(ROOT, 'docs/RULES.md'), 'utf8');
  expect(conditions(text)).toEqual(['Any value', 'Any name', 'Nothing else']);
  expect(() => conditions(text.replace('**Any name.**', '**Any name you like.**'))).toThrow();
  expect(() => conditions(text.replace(/^2\. \*\*Any name.*$/m, ''))).toThrow();
});

const [str, int] = [{ type: 'string' }, { type: 'integer' }];
const o = (properties: S, more: S = {}): S => ({ properties, ...more });
const REFUSED = '^(dim_[a-z]+_)+id$';
/** Old schema, new schema, and data that was valid and is now rejected, although the convention does not cover it. */
const BREAKS: Record<string, [S, S, unknown]> = {
  'a pattern that is not run, beside additionalProperties': [o({ id: str }, { patternProperties: { [REFUSED]: int }, additionalProperties: str }), o({ id: str, count: int }, { patternProperties: { [REFUSED]: int }, additionalProperties: str }), { id: 'a', count: 'many' }],
  'a pattern that is not run, beside unevaluatedProperties': [o({ id: str }, { patternProperties: { [REFUSED]: int }, unevaluatedProperties: str }), o({ id: str, count: int }, { patternProperties: { [REFUSED]: int }, unevaluatedProperties: str }), { count: 'many' }],
  'enum one level up': [o({ o: o({ id: str }) }, { enum: [{ o: { note: 5 } }, { o: {} }] }), o({ o: o({ id: str, note: str }) }, { enum: [{ o: { note: 5 } }, { o: {} }] }), { o: { note: 5 } }],
  'const two levels up, through items': [{ const: [{ o: { note: 5 } }], items: o({ o: o({}) }) }, { const: [{ o: { note: 5 } }], items: o({ o: o({ note: str }) }) }, [{ o: { note: 5 } }]],
  'enum in another allOf branch, one level up': [o({ o: o({}) }, { allOf: [{ enum: [{ o: { note: 5 } }] }] }), o({ o: o({ note: str }) }, { allOf: [{ enum: [{ o: { note: 5 } }] }] }), { o: { note: 5 } }],
  'the name is judged through a reference to the root': [o({ kind: o({ kind: { maxLength: 2 } }, { $dynamicRef: '#' }) }), o({ kind: o({ kind: { maxLength: 2 } }, { $dynamicRef: '#' }), note: str }), { kind: { note: 5 }, note: 'x' }],
  'another branch declares it': [{ allOf: [o({ id: str }), o({ note: str })] }, { allOf: [o({ id: str, note: int }), o({ note: str })] }, { note: 'x' }],
  'another branch has a pattern for it': [o({ o: o({}) }, { allOf: [o({ o: { patternProperties: { '^n': str } } })] }), o({ o: o({ note: int }) }, { allOf: [o({ o: { patternProperties: { '^n': str } } })] }), { o: { note: 'x' } }],
  'propertyNames one level up lists it': [o({ o: o({}) }, { allOf: [{ additionalProperties: { propertyNames: { enum: ['note'] } } }] }), o({ o: o({ note: str }) }, { allOf: [{ additionalProperties: { propertyNames: { enum: ['note'] } } }] }), { o: { note: 5 } }],
  'dependentRequired names it': [o({ o: o({}, { dependentRequired: { note: ['id'] } }) }), o({ o: o({ note: str }, { dependentRequired: { note: ['id'] } }) }), { o: { note: 5, id: 1 } }],
  'a pattern that excludes only the added name': [o({ id: str }, { patternProperties: { '^(?!(id|note)$)': str } }), o({ id: str, note: o({}, { type: 'object' }) }, { patternProperties: { '^(?!(id|note)$)': str } }), { id: 'a', note: 5, more: 's' }],
  'a pattern that excludes it by its first letter': [o({}, { patternProperties: { '^[^n]': str } }), o({ note: int }, { patternProperties: { '^[^n]': str } }), { note: 'x' }],
  'a pattern that excludes it by its length': [o({}, { patternProperties: { '^(.{0,3}|.{5,})$': int } }), o({ note: int }, { patternProperties: { '^(.{0,3}|.{5,})$': int } }), { note: 'x' }],
  'such a pattern in allOf, one level up': [o({ o: o({}) }, { allOf: [o({ o: { patternProperties: { '^(?!note$)': int } } })] }), o({ o: o({ note: int }) }, { allOf: [o({ o: { patternProperties: { '^(?!note$)': int } } })] }), { o: { note: 'x' } }],
  'additionalProperties in another allOf branch has a schema for it': [{ allOf: [o({}), { additionalProperties: str }] }, { allOf: [o({ note: int }), { additionalProperties: str }] }, { note: 'x' }],
  'propertyNames with such a pattern': [o({}, { propertyNames: { pattern: '^[^m-z]|^note$' } }), o({ note: int }, { propertyNames: { pattern: '^[^m-z]|^note$' } }), { note: 'x' }],
  'inside not': [{ not: o({ note: int }, { required: ['note'] }) }, { not: o({ note: {} }, { required: ['note'] }) }, { note: 'x' }],
};

describe('what earlier builds called safe', () => {
  const compile = judges();
  it.each(Object.entries(BREAKS))('%s', (_name, [old, now, data]) => {
    const [$schema, draft] = ['https://json-schema.org/draft/2020-12/schema', '2020-12'];
    const [before, after] = [compile(draft, { $schema, ...old }), compile(draft, { $schema, ...now })];
    expect([before?.(data), after?.(data)]).toEqual([true, false]);
    expect(['breaking', 'unknown']).toContain(summarize(diffJsonSchema({ $schema, ...old }, { $schema, ...now })).class);
  });
});

describe('what cannot be evaluated makes an added property unknown', () => {
  const says = (more: S, at: 'here' | 'above'): string[] => {
    const [old, now] = [o({ id: str }), o({ id: str, note: int })];
    return diffJsonSchema(at === 'here' ? { ...old, ...more } : { ...o({ o: old }), ...more }, at === 'here' ? { ...now, ...more } : { ...o({ o: now }), ...more }).map((c) => `${c.class}${c.proof ? ` (${c.proof})` : ''}`);
  };
  it.each(['here', 'above'] as const)('%s', (at) => {
    expect(says({}, at)).toEqual(['safe (convention)']);
    // On the closed list of keywords that cannot judge a name or its value.
    for (const more of [{ type: 'object' }, { title: 'x' }, { maxLength: 1, minItems: 1 }, { 'x-taplo': 1 }, { deprecationMessage: 'x' }, { $defs: { a: {} } }, { $id: 'https://a.example/b.json' }, { required: ['id'] }, { additionalProperties: true }, { oneOf: [{ required: ['a'] }, { type: 'string' }] }]) expect(says(more, at)).toEqual(['safe (convention)']);
    // On neither list, although none of these says anything about the name. Around the object they do not matter: they see other names.
    for (const more of [{ minProperties: 1 }, { maxProperties: 9 }, { patternProperties: { '^x-': {} } }, { propertyNames: true }, { dependentRequired: { a: ['b'] } }, { dependentSchemas: { a: {} } }, { dependencies: {} }, { unevaluatedProperties: true }, { not: { type: 'string' } }, { if: {} }, { then: {} }, { const: 'a' }, { enum: ['a'] }, { oneOf: [{ minProperties: 1 }] }]) expect([more, says(more, at)]).toEqual([more, at === 'here' ? ['unknown'] : ['safe (convention)']]);
    // Never seen, not resolved, not run, not in the form it should have.
    for (const more of [{ neverSeen: 1 }, { discriminator: { propertyName: 'a' } }, { 'x-kubernetes-validations': [] }, { 'x-anything': 1 }, { $ref: 'https://elsewhere.example/a.json' }, { allOf: [{ $ref: './not-here.json' }] }, { allOf: [{ neverSeen: 1 }] }, { $dynamicRef: '#x' }, { if: 5 }, { dependentRequired: [] }]) expect(says(more, at).join()).toMatch(/^unknown/);
  });
  it('a pattern that is not run', () => expect(says({ patternProperties: { [REFUSED]: str } }, 'here')).toEqual(['unknown']));
  it('the object stands inside a keyword that is not on the list of what may lead to it', () => {
    const at = (wrap: (s: S) => S): string[] => diffJsonSchema({ ...wrap({ $ref: '#/$defs/a' }), $defs: { a: o({ id: str }) } }, { ...wrap({ $ref: '#/$defs/a' }), $defs: { a: o({ id: str, note: int }) } }).map((c) => (c.class === 'safe' ? 'safe' : c.message));
    for (const wrap of [(s: S): S => ({ properties: { a: s } }), (s: S): S => ({ items: s }), (s: S): S => ({ patternProperties: { '^a': s } }), (s: S): S => ({ allOf: [{ additionalProperties: s }], properties: { a: s } })]) expect(at(wrap)[0]).toBe('safe');
    for (const k of ['not', 'if', 'then', 'else', 'contains', 'unevaluatedProperties']) expect(at((s) => ({ properties: { a: s }, [k]: s })).join()).toContain(`The object stands inside ${k}`);
  });
  it('a format is not proof that all is still accepted', () => {
    const pattern = (p: S): S => o(p, { patternProperties: { '^n': str } });
    expect(diffJsonSchema(pattern({}), pattern({ note: { type: 'string', format: 'email' } })).map((c) => [c.rule, c.class])).toEqual([['JS013', 'warning']]);
  });
  it('a proof that rests on a property deeper inside is the convention', () => {
    const pattern = (p: S): S => o(p, { patternProperties: { '^n': o({}) } });
    expect(diffJsonSchema(pattern({}), pattern({ note: o({ deep: int }) })).map((c) => [c.rule, c.proof])).toEqual([['JS002', 'convention']]);
  });
  it('every safe change has a proof, and no other change does', () => {
    const [old, now] = [o({ a: str, b: o({}, { additionalProperties: false }), c: { anyOf: [str, int] }, d: {} }), o({ a: { ...str, title: 'x' }, b: o({ n: int }, { additionalProperties: false }), c: { anyOf: [str, int, {}] }, d: int, e: str })];
    expect(diffJsonSchema(old, now).map((c) => [c.rule, c.class, c.proof])).toEqual([['JS017', 'safe', 'annotation'], ['JS002', 'safe', 'not allowed before'], ['JS019', 'warning', undefined], ['JS005', 'breaking', undefined], ['JS002', 'safe', 'convention']]);
    const pattern = (p: S): S => o(p, { patternProperties: { '^n': int } });
    expect(diffJsonSchema(pattern({}), pattern({ note: { type: 'number' } })).map((c) => [c.rule, c.proof])).toEqual([['JS002', 'accepts all that was accepted']]);
  });
});
