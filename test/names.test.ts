import { Ajv } from 'ajv';
import Ajv04 from 'ajv-draft-04';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { Targets } from '../src/check.js';
import { diffJsonSchema, summarize } from '../src/index.js';
import { diffSchemas } from '../src/json-schema.js';
import { FEATURES, fuzzNames, judges } from './fuzz/names.mjs';
import { check, Repo } from './helpers.js';

/*
 * A reference can lead to a place in a file the tool read and still not be found there: a schema named by `id`, a name
 * inside an annotation, a pointer that ends nowhere. What the tool cannot follow it must not call safe, and it must not
 * be silent about it either.
 */
type S = Record<string, unknown>;
type Files = Record<string, S>;

const D3 = 'http://json-schema.org/draft-03/schema#';
const D4 = 'http://json-schema.org/draft-04/schema#';
const D6 = 'http://json-schema.org/draft-06/schema#';
const D7 = 'http://json-schema.org/draft-07/schema#';
const D19 = 'https://json-schema.org/draft/2019-09/schema';
const D20 = 'https://json-schema.org/draft/2020-12/schema';
const [str, int] = [{ type: 'string' }, { type: 'integer' }];
const ROOT = 'a.schema.json';

const compare = (old: Files, now: Files): string[] =>
  diffJsonSchema(old[ROOT], now[ROOT], { file: ROOT, resolveOld: (p) => old[p], resolveNew: (p) => now[p] }).map((c) => `${c.rule} ${c.class}`);
const verdict = (old: Files, now: Files): string =>
  summarize(diffJsonSchema(old[ROOT], now[ROOT], { file: ROOT, resolveOld: (p) => old[p], resolveNew: (p) => now[p] })).class;

const options = { strict: false, validateFormats: false, logger: false } as const;
/** What a validator says about the data, with every other file added under its path. */
function judge(files: Files, data: unknown): boolean {
  const draft = String(files[ROOT]?.$schema);
  const ajv = draft === D4 ? new Ajv04.default(options) : draft === D20 ? new Ajv2020(options) : new Ajv(options);
  for (const [path, schema] of Object.entries(files)) if (path !== ROOT) ajv.addSchema(schema, path);
  return ajv.compile(files[ROOT] as S)(data) as boolean;
}

const by = ($schema: string, ref: string, more: S = {}): S => ({ $schema, properties: { v: { $ref: ref } }, ...more });
const inside = (item: S, ref = '#item', more: S = {}): S => ({ properties: { x: { $ref: ref } }, definitions: { item }, ...more });

/** Files before, what changes, and data that was valid and is now rejected. */
const BREAKS: Record<string, [Files, Files, unknown]> = {
  'draft 4: a definition used by its id, in a file reached by $ref': [
    { [ROOT]: { $schema: D4, type: 'object', properties: { v: { $ref: 'sub/b.json' } } }, 'sub/b.json': inside({ id: '#item', ...str }) },
    { 'sub/b.json': inside({ id: '#item', ...int }) }, { v: { x: 's' } }],
  'draft 7: a name inside an annotation': [
    { [ROOT]: { $schema: D7, properties: { a: { $ref: '#x' } }, 'x-taplo': { $id: '#x', ...str } } },
    { [ROOT]: { $schema: D7, properties: { a: { $ref: '#x' } }, 'x-taplo': { $id: '#x', ...int } } }, { a: 's' }],
  '2020-12: an $anchor inside an annotation': [
    { [ROOT]: by(D20, '#x', { 'x-taplo': { $anchor: 'x', ...str } }) },
    { [ROOT]: by(D20, '#x', { 'x-taplo': { $anchor: 'x', ...int } }) }, { v: 's' }],
  'draft 7: $ref to a file name that only an annotation has': [
    { [ROOT]: by(D7, 'x.json', { 'x-taplo': { $id: 'x.json', ...str } }) },
    { [ROOT]: by(D7, 'x.json', { 'x-taplo': { $id: 'x.json', ...int } }) }, { v: 's' }],
  'draft 4: an id under readOnly': [
    { [ROOT]: by(D4, '#x', { readOnly: { id: '#x', ...str } }) },
    { [ROOT]: by(D4, '#x', { readOnly: { id: '#x', ...int } }) }, { v: 's' }],
  'draft 4: an id under readOnly, in a file reached by $ref': [
    { [ROOT]: by(D4, 'b.json'), 'b.json': { properties: { x: { $ref: '#x' } }, readOnly: { id: '#x', ...str } } },
    { 'b.json': { properties: { x: { $ref: '#x' } }, readOnly: { id: '#x', ...int } } }, { v: { x: 's' } }],
  'draft 4: only the ids in the file reached by $ref change': [
    { [ROOT]: by(D4, 'b.json'), 'b.json': inside({ id: '#item', ...str }, '#item', { definitions: { a: { id: '#item', ...str }, b: { id: '#other', ...int } } }) },
    { 'b.json': inside({}, '#item', { definitions: { a: { id: '#other', ...str }, b: { id: '#item', ...int } } }) }, { v: { x: 's' } }],
  'draft 7: a name inside an annotation of a file reached by $ref': [
    { [ROOT]: by(D7, 'b.json'), 'b.json': { properties: { x: { $ref: '#x' } }, default: { $id: '#y' }, 'x-tombi': { deep: { in: { $id: '#x', ...str } } } } },
    { 'b.json': { properties: { x: { $ref: '#x' } }, default: { $id: '#y' }, 'x-tombi': { deep: { in: { $id: '#x', ...int } } } } }, { v: { x: 's' } }],
  'draft 7: a name in the other file': [
    { [ROOT]: by(D7, 'b.json#x'), 'b.json': { 'x-taplo': { $id: '#x', ...str } } },
    { 'b.json': { 'x-taplo': { $id: '#x', ...int } } }, { v: 's' }],
  'draft 7: a third file behind a name inside an annotation': [
    { [ROOT]: by(D7, '#x', { 'x-taplo': { $id: '#x', $ref: 'c.json' } }), 'c.json': str },
    { 'c.json': int }, { v: 's' }],
  'draft 4: a third file behind an id': [
    { [ROOT]: by(D4, 'b.json'), 'b.json': inside({ id: '#item', properties: { y: { $ref: 'c.json' } } }), 'c.json': str },
    { 'c.json': int }, { v: { x: { y: 's' } } }],
  'draft 7: $ref goes to another file with the same text around the name': [
    { [ROOT]: by(D7, 'b.json'), 'b.json': { properties: { x: { $ref: '#x' } }, 'x-taplo': { $id: '#x', ...str } }, 'c.json': { properties: { x: { $ref: '#x' } }, 'x-taplo': { $id: '#x', ...int } } },
    { [ROOT]: by(D7, 'c.json') }, { v: { x: 's' } }],
  '2020-12: a $dynamicAnchor in a definition that no $ref uses, in a file reached by $ref': [
    { [ROOT]: by(D20, 'b.json'), 'b.json': { $defs: { d: { $dynamicAnchor: 'node', ...str } }, properties: { x: { $ref: 'c.json' } } }, 'c.json': { properties: { w: { $dynamicRef: '#node' } }, $defs: { d: { $dynamicAnchor: 'node' } } } },
    { 'b.json': { $defs: { d: { $dynamicAnchor: 'node', ...int } }, properties: { x: { $ref: 'c.json' } } } }, { v: { x: { w: 's' } } }],
};

describe('a reference into a file that was read, which the tool cannot follow', () => {
  it.each(Object.entries(BREAKS))('%s', (name, [old, changed, data]) => {
    const now = { ...old, ...changed };
    expect([judge(old, data), judge(now, data)]).toEqual([true, name.startsWith('2020-12: a $dynamicAnchor') ? expect.any(Boolean) : false]);
    expect(['unknown', 'breaking']).toContain(verdict(old, now));
    // Unknown is only for a change.
    expect(compare(old, structuredClone(old))).toEqual([]);
  });

  /** Any change in such a file, also one that would be safe or a warning in another. */
  it.each([D3, D4, D6, D7, D19, D20, undefined])('makes every change in that file unknown: $schema %s', ($schema) => {
    const head = $schema === undefined ? {} : { $schema };
    for (const [ref, item] of [['#x', { id: '#x' }], ['#x', { $id: '#x' }], ['#x', { $anchor: 'x' }], ['#/definitions/gone', {}], ['#x', {}], ['x.json', { $id: 'x.json' }]] as [string, S][]) {
      const file = (more: S): S => ({ ...head, properties: { a: { $ref: ref } }, 'x-taplo': item, ...more });
      for (const [a, b] of [[{ title: 'a' }, { title: 'b' }], [{ required: ['a'] }, {}], [{}, { properties: { a: { $ref: ref }, n: str } }]] as [S, S][]) {
        expect([ref, a, verdict({ [ROOT]: file(a) }, { [ROOT]: file(b) })]).toEqual([ref, a, 'unknown']);
        const root = { [ROOT]: { ...head, properties: { v: { $ref: 'b.json' } } } };
        expect([ref, a, verdict({ ...root, 'b.json': file(a) }, { ...root, 'b.json': file(b) })]).toEqual([ref, a, 'unknown']);
      }
    }
  });

  it('an id under readOnly, in a root that names no draft', () => {
    const root = (type: S): S => ({ properties: { v: { $ref: '#x' } }, readOnly: { id: '#x', ...type } });
    expect([str, int].map((s) => new Ajv04.default(options).compile(root(s))({ v: 's' }))).toEqual([true, false]);
    expect(verdict({ [ROOT]: root(str) }, { [ROOT]: root(int) })).toBe('unknown');
  });

  it('a file that is new behind such a reference, when every other file is as it was', () => {
    const old: Files = { [ROOT]: by(D7, '#x', { 'x-taplo': { $id: '#x', $ref: 'c.json' } }) };
    expect(verdict(old, { ...old, 'c.json': int })).toBe('unknown');
    expect(compare(old, structuredClone(old))).toEqual([]);
  });

  it('says which reference it is', () => {
    const old = { [ROOT]: by(D7, 'b.json'), 'b.json': { properties: { x: { $ref: '#x' } }, title: 'a' } };
    const now = { ...old, 'b.json': { ...old['b.json'], title: 'b' } };
    expect(diffJsonSchema(old[ROOT], now[ROOT], { file: ROOT, resolveOld: (p) => (old as Files)[p], resolveNew: (p) => (now as Files)[p] })[0]?.message).toContain('"#x" in b.json');
  });

  it('a reference that leaves the repository keeps its answer', () => {
    for (const $schema of [D6, D7, D19, D20]) for (const ref of ['https://elsewhere.example/a.json', 'https://elsewhere.example/a.json#x', 'gone.json', 'gone.json#/definitions/x']) {
      const file = (more: S): S => ({ $schema, properties: { a: { $ref: ref } }, 'x-taplo': { $id: 'other.json' }, examples: [{ id: 'gone.json' }], ...more });
      expect(compare({ [ROOT]: file({ title: 'a' }) }, { [ROOT]: file({ title: 'b' }) })).toEqual(['JS017 safe']);
      expect(compare({ [ROOT]: file({ required: ['a'] }) }, { [ROOT]: file({}) })).toEqual(['JS004 warning']);
    }
  });
});

describe('each file is read by the draft that applies to it', () => {
  const used = { a: { $ref: '#/definitions/d' } };
  const file = ($schema: unknown, more: S = {}): S => ({ ...($schema === undefined ? {} : { $schema }), properties: used, definitions: { d: { id: '#d', ...str } }, ...more });
  const both = (root: unknown, b: unknown): string => verdict({ [ROOT]: by(root as string, 'b.json'), 'b.json': file(b, { title: 'a' }) }, { [ROOT]: by(root as string, 'b.json'), 'b.json': file(b, { title: 'b' }) });

  it('its own, or else that of the file the check starts from', () => {
    expect([both(D7, D7), both(D7, undefined), both(D20, D7), both(D4, D7)]).toEqual(['safe', 'safe', 'safe', 'unknown']);
    expect([both(D7, D4), both(D4, undefined), both('https://example.com/d', undefined)]).toEqual(['unknown', 'unknown', 'unknown']);
  });
  it.each([[[D7]], ['https://example.com/draft-07/strict'], [`${D7}/more`], [{ a: D7 }], [7], [null], ['http://json-schema.org/schema#']])('%j names no known draft', ($schema) => {
    expect(verdict({ [ROOT]: file($schema, { title: 'a' }) }, { [ROOT]: file($schema, { title: 'b' }) })).toBe('unknown');
    expect(both(D7, $schema)).toBe('unknown');
  });
  it.each([D7, 'http://json-schema.org/draft-07/schema', 'https://json-schema.org/draft-07/schema#', D6, D19, D20, `${D20}#`])('%s does', ($schema) => {
    expect(verdict({ [ROOT]: file($schema, { title: 'a' }) }, { [ROOT]: file($schema, { title: 'b' }) })).toBe('safe');
  });
  it('a file that is read by another draft than before is unknown', () => {
    const b = ($schema: string): Files => ({ [ROOT]: by(D7, 'b.json'), 'b.json': { $schema, prefixItems: [str] } });
    expect(compare(b(D7), b(D20))).toEqual(['JS900 unknown']);
  });
  it('a $ref beside other keywords, when the draft is not known', () => {
    const s = (more: S): S => ({ $schema: 'https://example.com/draft-07/strict', properties: { a: { type: 'string', $ref: '#/definitions/any', ...more } }, definitions: { any: {} } });
    expect(verdict({ [ROOT]: s({}) }, { [ROOT]: { ...s({}), properties: { a: str } } })).toBe('unknown');
  });
  it('draft 3: a file behind extends', () => {
    const files = (type: S): Files => ({ [ROOT]: { $schema: D3, extends: { $ref: 'b.json' } }, 'b.json': type });
    expect(verdict(files(str), files(int))).toBe('unknown');
  });
});

describe('what else can be behind a reference', () => {
  const change = (files: Files, path: string, to: S): string => verdict(files, { ...files, [path]: to });

  it('a keyword the tool does not analyse', () => {
    const files = { [ROOT]: { $schema: D7, 'x-more': [{ deep: { $ref: 'b.json#/definitions/d' } }] }, 'b.json': { definitions: { d: str } } };
    expect([change(files, 'b.json', { definitions: { d: int } }), change(files, 'b.json', { definitions: { d: str, e: int } })]).toEqual(['unknown', 'safe']);
  });
  it('the same name in two files that are read, when they differ', () => {
    const c = (type: S): S => ({ definitions: { i: { $id: 'https://example.com/i', ...type } } });
    const files = (type: S): Files => ({ [ROOT]: { ...by(D7, 'https://example.com/i'), definitions: { i: { $id: 'https://example.com/i', ...str }, c: { $ref: 'c.json' } } }, 'c.json': c(type) });
    expect(verdict(files(str), files(int))).toBe('unknown');
    expect(compare(files(int), files(int))).toEqual([]);
  });
  it('an $id beside a $ref in draft 7, which moves the $ref for some validators', () => {
    const files = { [ROOT]: { $schema: D7, properties: { v: { $id: 'sub/x.json', $ref: 'c.json' } } }, 'c.json': str, 'sub/c.json': str };
    expect([change(files, 'sub/c.json', int), change(files, 'c.json', int)]).toEqual(['unknown', 'breaking']);
  });
  it('a $dynamicRef inside not, when a schema with that anchor in another file accepts more', () => {
    const files = { [ROOT]: { $schema: D20, properties: { b: { $ref: 'b.json' } }, not: { $dynamicRef: 'b.json#n' } }, 'b.json': { $dynamicAnchor: 'n', ...str } };
    expect(change(files, 'b.json', { $dynamicAnchor: 'n', type: ['string', 'integer'] })).toBe('unknown');
    // Read alone it ends at the anchor beside it, and on the way through b.json at the one there.
    const c = { properties: { y: { not: { $dynamicRef: '#n' } } }, $defs: { d: { $dynamicAnchor: 'n' } } };
    const b = (type: unknown): S => ({ $dynamicAnchor: 'n', type, properties: { x: { $ref: 'c.json' } } });
    expect(change({ [ROOT]: { $schema: D20, $ref: 'b.json' }, 'b.json': b('object'), 'c.json': c }, 'b.json', b(['object', 'integer']))).toBe('unknown');
  });
  it('a name inside an annotation that is also the name of a file', () => {
    const files = { [ROOT]: by(D7, 'b.json', { 'x-taplo': { $id: 'b.json', ...str } }), 'b.json': str };
    expect(change(files, ROOT, by(D7, 'b.json', { 'x-taplo': { $id: 'b.json', ...int } }))).toBe('unknown');
  });
  it('a $ref inside an annotation with an $id, which not every validator reads there', () => {
    const files = { [ROOT]: by(D7, '#/x-taplo', { 'x-taplo': { $id: 'sub/x.json', properties: { a: { $ref: 'c.json' } } } }), 'c.json': str, 'sub/c.json': str };
    expect([change(files, 'c.json', int), change(files, 'sub/c.json', int)]).toEqual(['breaking', 'unknown']);
    // By its $id it is lib.json, and without that the file beside it.
    const url: Files = { [ROOT]: by(D7, '#/x-taplo', { 'x-taplo': { $id: 'https://example.com/z/x.json', properties: { a: { $ref: 'c.json' } } } }), 'c.json': str, 'lib.json': { $id: 'https://example.com/z/c.json', ...str } };
    const finder = (f: Files): Targets => new Targets((p) => f[p] && JSON.stringify(f[p]), () => Object.keys(f));
    const says = (now: Files): string => summarize(diffSchemas(url[ROOT], now[ROOT], { file: ROOT, old: finder(url), now: finder(now) })).class;
    expect([says({ ...url, 'c.json': int }), says({ ...url, 'lib.json': { $id: 'https://example.com/z/c.json', ...int } }), says(url)]).toEqual(['unknown', 'breaking', 'safe']);
  });
  it('a name in a file behind a keyword the tool does not analyse', () => {
    const files = { [ROOT]: { $schema: D3, extends: { $ref: 'b.json' } }, 'b.json': inside({ id: '#item', ...str }) };
    expect(change(files, 'b.json', inside({ id: '#item', ...int }))).toBe('unknown');
    const more = { [ROOT]: { $schema: D7, 'x-more': { $ref: 'b.json' } }, 'b.json': inside({ 'x-taplo': { $id: '#x', ...str } }, '#x') };
    expect(change(more, 'b.json', inside({ 'x-taplo': { $id: '#x', ...int } }, '#x'))).toBe('unknown');
  });
  it('a name that a definition has, and something inside an annotation too', () => {
    const files = (type: S): Files => ({ [ROOT]: by(D7, '#x', { definitions: { d: { $id: '#x', ...str } }, 'x-taplo': { $id: '#x', ...type } }) });
    expect(verdict(files(str), files(int))).toBe('unknown');
  });
  it('a file that names no draft, read together with files of different drafts', () => {
    const files = { [ROOT]: { $schema: D20, properties: { b: { $ref: 'b.json' } } }, 'b.json': { $schema: D7, properties: { c: { $ref: 'c.json' } } }, 'c.json': { title: 'a' } };
    expect(change(files, 'c.json', { title: 'b' })).toBe('unknown');
    expect(change({ ...files, 'b.json': { ...files['b.json'], $schema: D19 } }, 'c.json', { title: 'b' })).toBe('safe');
  });
  it('the order of keys is no change', () => {
    const files = { [ROOT]: { $schema: D4, properties: { v: { $ref: 'b.json' }, w: { $ref: 'c.json' } } }, 'b.json': { type: 'string', title: 'b' }, 'c.json': int };
    expect(compare(files, { [ROOT]: { properties: { w: { $ref: 'c.json' }, v: { $ref: 'b.json' } }, $schema: D4 }, 'b.json': { title: 'b', type: 'string' }, 'c.json': int })).toEqual([]);
  });
  it('a YAML file whose aliases go round in a circle ends', () => {
    const file = (title: string): S => { const x: S = { $id: '#x', title }; x.definitions = { x }; x['x-more'] = x; return { definitions: x, more: x }; };
    const files = (title: string): Files => ({ [ROOT]: { $schema: D7, properties: { v: { $ref: 'b.yaml#/more' } } }, 'b.yaml': file(title) });
    expect(['safe', 'unknown']).toContain(verdict(files('a'), files('b')));
  });
});

describe('random repositories', () => {
  const tool = { diffSchemas, Targets, summarize };
  it.each([1, 2])('nothing is called safe that the judges reject, seed %i', (seed) => {
    const got = fuzzNames(tool, { pairs: 3000, seed });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    expect(got.judged).toBeGreaterThan(1000);
  });
  it.each(FEATURES)('written with %s: nothing is called safe that the judges reject', (only) => {
    const got = fuzzNames(tool, { pairs: 3000, seed: 7, only });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    // Each pair has it, and enough of them were judged.
    expect(got.features[only]?.pairs).toBe(got.pairs);
    expect(got.judged).toBeGreaterThan(1000);
    expect(got.broke).toBeGreaterThan(5);
    if (only === 'aliases' || only === 'merge') expect(got.written[only]).toBeGreaterThan(500);
  });
  it('a property that is new in a schema inside examples counts as added', () => {
    // The pair with this seed has a $ref to #/examples. Only the convention rejects its data.
    expect(fuzzNames(tool, { pairs: 5, seed: 850879938 })).toMatchObject({ wrong: 0, excused: 1 });
  });
  it('the judge reads # as the file it is in, also behind a pointer to a $ref', () => {
    const files = (ref: string, kind: S): Files => ({
      'a.json': { $schema: D19, properties: { kind: { $ref: ref }, tag: { $ref: '#' } } },
      'b.json': { $schema: D19, properties: { kind }, definitions: { d: { $ref: 'a.json' } } },
    });
    const ask = (ref: string, kind: S): unknown => judges()('2019-09', files(ref, kind))?.({ kind: { tag: { kind: 'a long text' } } });
    expect([ask('b.json#/definitions/d', int), ask('a.json', int), ask('b.json', str)]).toEqual([true, true, true]);
    expect(judges()('2019-09', files('b.json', int))?.({ kind: { kind: 'a long text' } })).toBe(false);
  });
  it('a tool that is silent about what it does not know is caught', () => {
    const silent: typeof diffSchemas = (...x) => diffSchemas(...x).filter((c) => c.class !== 'unknown');
    expect(fuzzNames({ ...tool, diffSchemas: silent }, { pairs: 3000, seed: 1, show: 0 }).wrong).toBeGreaterThan(5);
  });
});

describe('in a repository', () => {
  const root = { $schema: D4, type: 'object', properties: { v: { $ref: 'sub/b.json' } } };
  const item = (type: string): S => ({ properties: { x: { $ref: '#item' } }, definitions: { item: { id: '#item', type } } });
  const yaml = (type: string): string => `properties:\n  x:\n    $ref: '#item'\ndefinitions:\n  item:\n    id: '#item'\n    type: ${type}\n`;
  async function go(old: Record<string, unknown>, now: Record<string, unknown>, ...args: string[]): Promise<[string, number | null]> {
    const r = new Repo();
    for (const [p, c] of Object.entries(old)) r.write(p, c);
    r.commit();
    for (const [p, c] of Object.entries(now)) if (c === undefined) r.git('rm', '-q', p); else r.write(p, c);
    r.commit();
    const got = await check(r.dir, '--base', 'HEAD~1', ...args);
    return [got.result, got.code];
  }

  it('the file reached by $ref is JSON or YAML', async () => {
    const [json, yml] = [{ 'a.schema.json': root, 'sub/b.json': item('string') }, { 'a.schema.json': { ...root, properties: { v: { $ref: 'sub/b.yaml' } } }, 'sub/b.yaml': yaml('string') }];
    expect(await Promise.all([
      go(json, { 'sub/b.json': item('integer') }), go(json, { 'sub/b.json': item('integer') }, '--schemas', 'a.schema.json'), go(yml, { 'sub/b.yaml': yaml('integer') }),
      go(json, { 'other.txt': 'x' }), go(yml, { 'other.txt': 'x' }),
    ])).toEqual([['unknown', 2], ['unknown', 2], ['unknown', 2], ['safe', 0], ['safe', 0]]);
  });
  it('the name stands inside an annotation', async () => {
    const s = (type: string): S => ({ $schema: D7, properties: { a: { $ref: '#x' } }, 'x-taplo': { $id: '#x', type } });
    expect(await Promise.all([go({ 'a.schema.json': s('string') }, { 'a.schema.json': s('integer') }), go({ 'a.schema.json': s('string') }, { 'other.txt': 'x' })])).toEqual([['unknown', 2], ['safe', 0]]);
  });
  it('the name is an id or an annotation in a file that no path leads to', async () => {
    const a = ($schema: string): S => ({ $schema, properties: { v: { $ref: 'https://example.com/item' } } });
    const lib = (type: string): S => ({ $schema: D4, definitions: { item: { id: 'https://example.com/item', type } } });
    const hidden = (type: string): S => ({ $schema: D7, $id: 'https://example.com/lib', 'x-taplo': { $id: 'item', type } });
    expect(await Promise.all([
      go({ 'a.schema.json': a(D4), 'lib/x.json': lib('string') }, { 'lib/x.json': lib('integer') }, '--schemas', 'a.schema.json'),
      go({ 'a.schema.json': a(D7), 'lib/x.json': hidden('string') }, { 'lib/x.json': hidden('integer') }, '--schemas', 'a.schema.json'),
      go({ 'a.schema.json': a(D4), 'lib/x.json': { ...lib('string'), $schema: undefined } }, { 'lib/x.json': { ...lib('integer'), $schema: undefined } }),
      go({ 'a.schema.json': a(D4), 'lib/x.json': lib('string') }, { 'other.txt': 'x' }, '--schemas', 'a.schema.json'),
      // A list of schemas has the same address in it, and is none.
      go({ 'a.schema.json': a(D7), 'list.json': { items: [{ id: 'https://example.com/item', n: 1 }] } }, { 'list.json': { items: [{ id: 'https://example.com/item', n: 2 }] } }),
      // The URL that an id at the top makes of a relative $ref.
      go({ 'a.schema.json': { $schema: D4, id: 'https://example.com/s/a.json', $ref: 'c.json' }, 'lib/c.json': { id: 'https://example.com/s/c.json', type: 'string' } }, { 'lib/c.json': { id: 'https://example.com/s/c.json', type: 'integer' } }),
    ])).toEqual([['unknown', 2], ['unknown', 2], ['unknown', 2], ['safe', 0], ['safe', 0], ['unknown', 2]]);
  });
  it('a file that only moved is JS021, in every draft', async () => {
    expect(await go({ 'x/a.schema.json': root, 'x/sub/b.json': item('string') }, { 'x/a.schema.json': undefined, 'x/sub/b.json': undefined, 'y/a.schema.json': root, 'y/sub/b.json': item('string') })).toEqual(['warning', 0]);
    expect((await go({ 'x/a.schema.json': root, 'x/sub/b.json': item('string'), 'y/sub/b.json': item('integer') }, { 'x/a.schema.json': undefined, 'y/a.schema.json': root }))[1]).toBe(2);
  });
});
