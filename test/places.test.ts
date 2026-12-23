import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { diffJsonSchema, summarize } from '../src/index.js';
import { check, Repo } from './helpers.js';

/*
 * A YAML alias is one object in two places. Under two `$id`s the same text means two things: `#/...` starts at another
 * schema and a relative URL at another address. What the tool found out in one place says nothing about the other.
 */
type S = Record<string, unknown>;
type Files = Record<string, unknown>;

const D7 = 'http://json-schema.org/draft-07/schema#';
const D20 = 'https://json-schema.org/draft/2020-12/schema';
const ROOT = 'a.schema.json';
const [str, int] = [{ type: 'string' }, { type: 'integer' }];
const by = (draft: string, properties: Record<string, string>, more: S = {}): S => ({ $schema: draft, properties: Object.fromEntries(Object.entries(properties).map(([k, $ref]) => [k, { $ref }])), ...more });

const diff = (old: Files, now: Files): ReturnType<typeof diffJsonSchema> => diffJsonSchema(old[ROOT], now[ROOT], { file: ROOT, resolveOld: (p) => old[p], resolveNew: (p) => now[p] });
const verdict = (old: Files, now: Files): string => summarize(diff(old, now)).class;
function judge(files: Files, data: unknown): boolean {
  const ajv = new ((files[ROOT] as S).$schema === D20 ? Ajv2020 : Ajv)({ strict: false, logger: false });
  // ajv knows no alias: it gets the file with the text written out in both places.
  const plain = (v: unknown): S => JSON.parse(JSON.stringify(v)) as S;
  for (const [p, s] of Object.entries(files)) if (p !== ROOT) ajv.addSchema(plain(s), p);
  return ajv.compile(plain(files[ROOT]))(data) as boolean;
}

const two = { p1: 'defs.yaml#/definitions/base', p2: 'defs.yaml#/definitions/inner' };
const defs = (base: string, t: string, inner: string, rest = 'allOf: [*b]'): unknown => parse(`definitions: {base: &b ${base}, t: ${t}, inner: {$id: "https://ex.com/in/inner.json", definitions: {t: ${inner}}, ${rest}}}`);
const Q = '{properties: {q: {$ref: "#/definitions/t"}}}';

const circle = (t: string): unknown => parse(`definitions: {base: &b {$ref: "#/definitions/t"}, t: {$ref: "https://ex.com/in/inner.json#/definitions/use"}, inner: {$id: "https://ex.com/in/inner.json", definitions: {t: {type: ${t}}, use: *b}}}`);

/** The file with the aliases before and after, the root, and data that was valid and is now rejected. */
const BREAKS: Record<string, [unknown, unknown, S, unknown]> = {
  'the comparison of two schemas': [defs(Q, '{type: string}', '{type: integer}'), defs(Q, '{type: string}', '{type: integer, minimum: 5}'), by(D7, two), { p2: { q: 1 } }],
  'the comparison inside a keyword that is not analysed': [
    defs(Q, '{type: string}', '{type: integer}', 'not: {not: *b}'), defs(Q, '{type: string}', '{type: integer, minimum: 5}', 'not: {not: *b}'),
    by(D7, two, { not: { not: { properties: { p1: { $ref: two.p1 } } } } }), { p2: { q: 1 } }],
  'a $ref that is only a $ref, which seems to go round in a circle': [circle('integer'), circle('string'), by(D7, { p1: two.p1 }), { p1: 1 }],
};

describe('one object in two places', () => {
  it.each(Object.entries(BREAKS))('%s', (_, [a, b, root, data]) => {
    const [old, now] = [{ [ROOT]: root, 'defs.yaml': a }, { [ROOT]: root, 'defs.yaml': b }];
    expect([judge(old, data), judge(now, data)]).toEqual([true, false]);
    expect(['breaking', 'unknown']).toContain(verdict(old, now));
    expect(diff(old, old)).toEqual([]);
  });

  it('what applies to an object that a property is added to', () => {
    // The alias under the $id brings in a pattern, and the one before it brings in nothing.
    const f = (added: string): unknown => parse(`definitions: {o: {properties: {a: {}${added}}}, t: {}, both: {allOf: [{$ref: "#/definitions/o"}, {allOf: [&r {$ref: "#/definitions/t"}, {$id: "https://ex.com/in/inner.json", definitions: {t: {patternProperties: {"^n": {type: string}}}}, allOf: [*r]}]}]}}`);
    const root = by(D7, { v: 'defs.yaml#/definitions/both' });
    const [old, now] = [{ [ROOT]: root, 'defs.yaml': f('') }, { [ROOT]: root, 'defs.yaml': f(', note: {type: integer}') }];
    expect([judge(old, { v: { note: 'x' } }), judge(now, { v: { note: 'x' } })]).toEqual([true, false]);
    expect(verdict(old, now)).toBe('unknown');
  });

  it('a file that only the second place leads to', () => {
    const f = parse('definitions: {base: &b {properties: {q: {$ref: "x.json"}}}, inner: {$id: "sub/inner.json", allOf: [*b]}}') as unknown;
    const files = { [ROOT]: by(D7, two), 'defs.yaml': f, 'x.json': str, 'sub/x.json': int };
    expect(['breaking', 'unknown']).toContain(verdict(files, { ...files, 'sub/x.json': { ...int, minimum: 5 } }));
  });

  it('a name inside an alias has an address in each place', () => {
    const f = (t: string): unknown => parse(`definitions: {base: &b {definitions: {n: {$anchor: n, properties: {q: {$ref: "#/definitions/t"}}}}}, one: {$id: "https://ex.com/one", definitions: {t: {type: string}, b: *b}}, two: {$id: "https://ex.com/two", definitions: {t: {type: ${t}}, b: *b}}}`);
    const root = by(D20, { a: 'defs.yaml', b: 'https://ex.com/one#n', c: 'https://ex.com/two#n' });
    const files = (t: string): Files => ({ [ROOT]: { ...root, $defs: { d: (f(t) as S).definitions } }, 'defs.yaml': f(t) });
    expect(['breaking', 'unknown']).toContain(verdict(files('[integer, string]'), files('string')));
  });

  it('where both places mean the same, the answer stays exact', () => {
    const f = (more: string): unknown => parse(`definitions: {base: &b {properties: {q: {type: string${more}}}}, inner: {$id: "https://ex.com/in/inner.json", allOf: [*b]}}`);
    const root = by(D7, two);
    expect(verdict({ [ROOT]: root, 'defs.yaml': f('') }, { [ROOT]: root, 'defs.yaml': f(', title: x') })).toBe('safe');
    expect(verdict({ [ROOT]: root, 'defs.yaml': f(', minLength: 2') }, { [ROOT]: root, 'defs.yaml': f('') })).toBe('warning');
  });

  it('a circle of aliases in which every round has another address ends, and is not safe', () => {
    const f = (t: string): unknown => parse(`&a {$id: "x/", title: ${t}, properties: {p: *a, r: {$ref: y.json}}}`);
    const root = by(D7, { v: 'defs.yaml' });
    const files = { [ROOT]: root, 'defs.yaml': f('a') };
    expect(verdict(files, { ...files, 'defs.yaml': f('b') })).toBe('unknown');
    const g = (t: string): unknown => parse(`definitions: {base: &b {$id: "x/", title: ${t}, properties: {p: {$id: "y/", items: *b}}}}`);
    expect(verdict({ [ROOT]: by(D7, { p1: two.p1 }), 'defs.yaml': g('a') }, { [ROOT]: by(D7, { p1: two.p1 }), 'defs.yaml': g('b') })).toBe('unknown');
  });

  it('in a repository', async () => {
    const yaml = (more: string): string => `definitions: {base: &b {properties: {q: {$ref: "#/definitions/t"}}}, t: {type: string}, inner: {$id: inner.json, definitions: {t: {type: integer${more}}}, allOf: [*b]}}`;
    const r = new Repo();
    r.write(ROOT, by(D7, two)).write('defs.yaml', yaml('')).commit();
    r.write('defs.yaml', yaml(', minimum: 5')).commit();
    const got = await check(r.dir, '--base', 'HEAD~1');
    expect([got.result, got.changes.map((c) => c.pointer)]).toEqual(['unknown', ['/properties/p2/allOf']]);
  });
});

describe('keywords beside a $ref in a schema with an $id', () => {
  // The tool compares them as a schema of their own. `#` in them is still the schema that they are written in.
  it.each([['https://ex.com/w', '#/$defs/t'], ['sub/w.json', 't.json'], ['sub/w.json', '#t']])('$id %s, $ref %s', ($id, $ref) => {
    const w = (t: S): S => ({ $id, $ref: '#/$defs/o', properties: { q: { $ref } }, $defs: { o: { properties: { z: {} } }, t: { ...($ref === '#t' ? { $anchor: 't' } : $ref === 't.json' ? { $id: 't.json' } : {}), ...t } } });
    const files = (t: S): Files => ({ [ROOT]: { $schema: D20, $id: 'https://ex.com/root', properties: { w: w(t) } } });
    expect([judge(files(str), { w: { q: 'x' } }), judge(files(int), { w: { q: 'x' } })]).toEqual([true, false]);
    expect(verdict(files(str), files(int))).toBe('breaking');
    expect(diff(files(str), files(str))).toEqual([]);
  });
});
