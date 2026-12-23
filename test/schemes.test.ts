import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { Targets } from '../src/check.js';
import { diffJsonSchema, summarize } from '../src/index.js';
import { diffSchemas } from '../src/json-schema.js';
import { addressOf, readings } from '../src/util.js';
import { random } from './fuzz/generate.mjs';
import { check, Repo } from './helpers.js';

/*
 * A reference is resolved as RFC 3986 section 5.2 says, whatever the scheme of the base is. A text for which that gives
 * no single address, or another one than the URL class of the platform, never counts as one that leaves the repository.
 */
type S = Record<string, unknown>;
type Files = Record<string, unknown>;

const D7 = 'http://json-schema.org/draft-07/schema#';
const D20 = 'https://json-schema.org/draft/2020-12/schema';
const ROOT = 'schemas/customer.schema.json';
const [str, int] = [{ type: 'string' }, { type: 'integer' }];

const finder = (f: Files): Targets => new Targets((p) => (f[p] === undefined ? undefined : JSON.stringify(f[p])), () => Object.keys(f));
const verdict = (old: Files, now: Files): string => {
  const go = (a: Files, b: Files): ReturnType<typeof diffSchemas> => diffSchemas(a[ROOT], b[ROOT], { file: ROOT, old: finder(a), now: finder(b) });
  expect(go(old, old)).toEqual([]);
  return summarize(go(old, now)).class;
};

/** RFC 3986, sections 5.4.1 and 5.4.2. */
const BASE = 'http://a/b/c/d;p?q';
const RFC: [string, string][] = [
  ['g:h', 'g:h'], ['g', 'http://a/b/c/g'], ['./g', 'http://a/b/c/g'], ['g/', 'http://a/b/c/g/'], ['/g', 'http://a/g'], ['//g', 'http://g/'],
  ['?y', 'http://a/b/c/d;p?y'], ['g?y', 'http://a/b/c/g?y'], [';x', 'http://a/b/c/;x'], ['g;x', 'http://a/b/c/g;x'], ['g;x?y', 'http://a/b/c/g;x?y'],
  ['', 'http://a/b/c/d;p?q'], ['.', 'http://a/b/c/'], ['./', 'http://a/b/c/'], ['..', 'http://a/b/'], ['../', 'http://a/b/'], ['../g', 'http://a/b/g'],
  ['../..', 'http://a/'], ['../../', 'http://a/'], ['../../g', 'http://a/g'],
  ['../../../g', 'http://a/g'], ['../../../../g', 'http://a/g'], ['/./g', 'http://a/g'], ['/../g', 'http://a/g'], ['g.', 'http://a/b/c/g.'], ['.g', 'http://a/b/c/.g'],
  ['g..', 'http://a/b/c/g..'], ['..g', 'http://a/b/c/..g'], ['./../g', 'http://a/b/g'], ['./g/.', 'http://a/b/c/g/'], ['g/./h', 'http://a/b/c/g/h'], ['g/../h', 'http://a/b/c/h'],
  ['#s', 'http://a/b/c/d;p?q'], ['g#s', 'http://a/b/c/g'], ['g?y#s', 'http://a/b/c/g?y'], ['g;x?y#s', 'http://a/b/c/g;x?y'], ['g#s/./x', 'http://a/b/c/g'], ['g#s/../x', 'http://a/b/c/g'],
  ['g;x=1/./y', 'http://a/b/c/g;x=1/y'], ['g;x=1/../y', 'http://a/b/c/y'], ['g?y/./x', 'http://a/b/c/g?y/./x'], ['g?y/../x', 'http://a/b/c/g?y/../x'],
];
/** No section of the RFC has these. The RFC says how they are made, and ajv makes the same. */
const OPAQUE: [string, string, string][] = [
  ['urn:acme:schemas/customer', 'address', 'urn:acme:schemas/address'], ['urn:example:customer', 'address', 'urn:address'],
  ['tag:ex.com,2024:s/customer', 'address', 'tag:ex.com,2024:s/address'], ['classpath:schemas/a.json', 'b.json', 'classpath:schemas/b.json'],
  ['classpath:/schemas/a.json', '../b.json', 'classpath:/b.json'], ['res:a/b', './c', 'res:a/c'], ['urn:a/b', '/c', 'urn:/c'], ['urn:a:x/y/b', '../c', 'urn:a:x/c'],
  ['urn:a/b', '?x', 'urn:a/b?x'], ['urn:a:b/c', '%64', 'urn:a:b/d'], ['foo://EX.com/a', 'b', 'foo://ex.com/b'],
];

describe('the address of a reference', () => {
  const ajv = (base: string, ref: string): string => new Ajv().opts.uriResolver.resolve(base, ref).replace(/^(http:\/\/\w+)$/, '$1/');
  it.each(RFC)('RFC 3986 5.4: %s', (ref, url) => {
    expect(readings(addressOf(ref, BASE))).toEqual([url]);
    // An address here is without its fragment.
    expect(ajv(BASE, ref).replace(/#.*$/, '')).toBe(url);
  });
  it('RFC 3986 5.4.2: http:g, which the RFC and the URL class read in two ways', () => {
    expect(addressOf('http:g', BASE)).toMatchObject({ sure: false, readings: ['http:g', 'http://a/b/c/g', 'http://g/'] });
  });
  it.each(OPAQUE)('%s and %s', (base, ref, url) => {
    expect(readings(addressOf(ref, base))).toEqual([url]);
    expect(ajv(base, ref)).toBe(url);
  });
  it.each(['a\\b', ' b', 'b ', 'b\tc', 'b\nc', 'b%zz', '1a:b', 'https://ex.com:port/b', 'https://e[x.com/b', 'https:/ex.com/b', 'urn:x/../y', 'https://0x7f.1/b', '\ud800'])('%j is no single address', (ref) => {
    expect(addressOf(ref, 'https://ex.com/a').sure).toBe(false);
  });
  it('one that climbs out of the repository is not a file at its top', () => {
    const files = (t: S): Files => ({ [ROOT]: { $schema: D7, properties: { v: { $ref: '../../x.json' } } }, ...t });
    expect(verdict(files({ 'x.json': str }), files({ 'x.json': int }))).toBe('unknown');
    expect(verdict(files({ 'y.json': str }), files({ 'y.json': int }))).toBe('safe');
  });
});

const BASES = ['urn:acme:schemas/', 'tag:acme.example,2024:schemas/', 'classpath:schemas/', 'classpath:/schemas/', 'res:schemas/', 'https://acme.example/schemas/', 'foo://acme/schemas/'];
describe.each(BASES)('a relative $ref under the $id %s', (base) => {
  it.each([D7, D20])('leads to the $id it stands for: %s', ($schema) => {
    for (const ref of ['address', './address', 'x/../address', '%61ddress', 'address#/properties/zip', 'address#']) {
      const whole = !ref.includes('/properties');
      const files = (t: S): Files => ({
        [ROOT]: { $schema, $id: `${base}customer`, properties: { address: { $ref: ref } } },
        'lib/address.yaml': { $id: `${base}address`, properties: { zip: t } },
      });
      const data = whole ? { address: { zip: 'x' } } : { address: 'x' };
      const judge = (f: Files): unknown => {
        const ajv = new ($schema === D20 ? Ajv2020 : Ajv)({ strict: false, logger: false });
        ajv.addSchema(f['lib/address.yaml'] as S);
        return ajv.compile(f[ROOT] as S)(data);
      };
      expect([ref, judge(files(str)), judge(files(int))]).toEqual([ref, true, false]);
      expect([ref, verdict(files(str), files(int))]).toEqual([ref, 'breaking']);
    }
  });
  it('a schema inside, with a relative $id of its own', () => {
    const files = (t: S): Files => ({ [ROOT]: { $schema: D20, $id: `${base}customer`, properties: { a: { $ref: 'in/item' } }, $defs: { i: { $id: 'in/item', properties: { z: { $ref: 'zip' } }, $defs: { z: { $id: 'zip', ...t } } } } } });
    expect(verdict(files(str), files(int))).toBe('breaking');
  });
});

describe('a reference that has no single address', () => {
  const root = (id: string, ref: string, more: S = {}): S => ({ $schema: D7, $id: id, properties: { v: { $ref: ref } }, ...more });
  /** What the reference may lead to gets narrower, and the root is as it was. */
  it.each([
    ['https://ex.com/s/a', 'https:b', 'https://ex.com/s/b'], ['https://ex.com/s/a', 'x\\b', 'https://ex.com/s/x/b'], ['https://ex.com/s/a', ' b', 'https://ex.com/s/b'],
    ['https://ex.com/s/a', 'https:/ex.com/b', 'https://ex.com/b'], ['https://ex.com/s/a', 'https://0x7f.1/b', 'https://127.0.0.1/b'], ['https://ex.com\\s\\a', 'b', 'https://ex.com/s/b'],
    ['urn:a:x/a', 'urn:a:x/../b', 'urn:/b'], ['urn:a:x/a', 'urn:a:x/../b', 'urn:a:x/../b'],
  ])('%s and %s may be %s', (id, ref, other) => {
    const files = (t: S): Files => ({ [ROOT]: root(id, ref), 'lib/b.json': { $id: other, ...t } });
    expect(['unknown', 'breaking']).toContain(verdict(files(str), files(int)));
  });
  it('makes every change that does not break unknown, also when it leads to nothing', () => {
    for (const ref of ['https:b', 'x\\b', ' b', 'b%zz', '1a:b', 'https://ex.com:port/b']) {
      expect([ref, verdict({ [ROOT]: root('https://ex.com/s/a', ref) }, { [ROOT]: root('https://ex.com/s/a', ref, { title: 'x' }) })]).toEqual([ref, 'unknown']);
      expect([ref, verdict({ [ROOT]: root('https://ex.com/s/a', 'b', { title: 'a' }) }, { [ROOT]: root('https://ex.com/s/a', 'b', { title: 'b' }) })]).toEqual([ref, 'safe']);
    }
  });
  it('may lead to any file, so a change in one of those is unknown', () => {
    const files = (ref: string, t: S): Files => ({ [ROOT]: root('https://ex.com/s/a', ref), 'lib/z.json': { $id: 'urn:z', ...t }, 'lib/plain.json': { type: 'object' } });
    for (const ref of ['https:b', 'x\\b', 'a//b/../c', 'b//', '%2e%2e/b']) {
      const sure = addressOf(ref, 'https://ex.com/s/a').sure;
      expect([ref, verdict(files(ref, str), files(ref, int))]).toEqual([ref, sure ? 'safe' : 'unknown']);
    }
    expect(['https:b', 'x\\b', 'a//b/../c', 'b//'].map((ref) => addressOf(ref, 'https://ex.com/s/a').sure)).toEqual([false, false, false, false]);
    expect(verdict(files('b', str), files('b', int))).toBe('safe');
    expect(verdict(files('b', str), { ...files('b', str), 'lib/plain.json': { type: 'array' } })).toBe('safe');
  });
  it.each([['x\\b.json', 'schemas/x/b.json'], ['.\\b.json', 'schemas/b.json'], ['..\\b.json', 'b.json'], ['file:b.json', 'schemas/b.json'], [' b.json', 'schemas/b.json'], ['b\t.json', 'schemas/b.json']])('without an $id around it: %j may be the file %s', (ref, path) => {
    const files = (t: S): Files => ({ [ROOT]: { $schema: D7, properties: { v: { $ref: ref } } }, [path]: t });
    expect(verdict(files(str), files(int))).toBe('unknown');
  });
  it('one that starts from an $id that ends in dots', () => {
    const files = (t: S): Files => ({ [ROOT]: root('https://ex.com/s/..', 'b'), 'lib/b.json': { $id: 'https://ex.com/s/b', ...t } });
    expect(verdict(files(str), files(int))).toBe('unknown');
  });
  it('an $id that has none counts only for what starts from it', () => {
    const f = (ref: string, title: string): Files => ({ [ROOT]: { $schema: D7, $id: ' https://ex.com/a', title, properties: { v: { $ref: ref } }, definitions: { d: str } } });
    expect(verdict(f('#/definitions/d', 'a'), f('#/definitions/d', 'b'))).toBe('safe');
    expect(verdict(f('https://ex.com/z', 'a'), f('https://ex.com/z', 'b'))).toBe('safe');
    expect(verdict(f('z', 'a'), f('z', 'b'))).toBe('unknown');
  });
});

it('random references: what ajv or the URL class takes for the $id of a file never counts as one that leaves the repository', () => {
  const r = random(5);
  const SCHEMES = ['https:', 'http:', 'urn:', 'tag:', 'classpath:', 'res:', 'file:', 'foo:', 'URN:', 'x+y.z:', ''];
  const HOSTS = ['', '//ex.com', '//EX.com:443', '//ex.com:80', '//u@ex.com', '//[::1]', '//', '//%65x.com'];
  const PIECES = ['a', 'b', 'c.json', '..', '.', '', 'a:b', '%61', '%2e%2e', '%2F', '%zz', 'B', 'é', ' ', '\\', '@', '~', ';x=1', '%C3%A9', '+', 'a%20b', '\t'];
  const path = (): string => (r.chance(0.5) ? '/' : '') + Array.from({ length: 1 + r.int(4) }, () => r.pick(PIECES)).join('/') + (r.chance(0.15) ? r.pick(['?', '?q', '?q=/../a']) : '');
  const address = (scheme: string): string => scheme + (scheme && r.chance(0.6) ? r.pick(HOSTS) : '') + path();
  const attempt = (f: () => string): string | undefined => { try { return f(); } catch { return undefined; } };
  let met = 0;
  let plain = 0;
  const missed: string[][] = [];
  for (let i = 0; i < 6000; i++) {
    const base = address(r.pick(SCHEMES.slice(0, -1)));
    const ref = r.chance(0.8) ? address('') : address(r.pick(SCHEMES));
    if (ref === '') continue;
    // A schema without an $id, and a file without one: the reference is a path, as a reader of files takes it.
    const path = attempt(() => decodeURIComponent(new URL(ref, `file:///r/${ROOT}`).href.replace(/[?#].*$/, '')).replace('file:///r/', ''));
    if (path && !path.includes(':') && path !== ROOT && !/^$|\/$/.test(path)) {
      const files = (t: S): Files => ({ [ROOT]: { $schema: D7, properties: { v: { $ref: ref } } }, [path]: t });
      plain++;
      if (!['breaking', 'unknown'].includes(verdict(files(str), files(int)))) missed.push(['(none)', ref, path]);
    }
    const to = [attempt(() => new Ajv().opts.uriResolver.resolve(base, ref)), attempt(() => new URL(ref, base).href)];
    for (const id of new Set(to)) {
      if (!id || id === ref) continue;
      const files = (t: S): Files => ({ [ROOT]: { $schema: D7, $id: base, properties: { v: { $ref: ref } } }, 'lib/other.json': { $id: id, ...t } });
      // A reference to the root itself is another case.
      if (readings(addressOf(id)).some((x) => readings(addressOf(base)).includes(x))) continue;
      met++;
      if (!['breaking', 'unknown'].includes(verdict(files(str), files(int)))) missed.push([base, ref, id]);
    }
  }
  expect(missed).toEqual([]);
  expect(met).toBeGreaterThan(4000);
  expect(plain).toBeGreaterThan(900);
});

it('used as a library, whoever looks an address up gets every form of it', () => {
  const go = (ref: string, key: string): string => {
    const root = { $schema: D7, $id: 'https://ex.com/s/a', properties: { v: { $ref: ref } } };
    const has = (t: S) => (p: string): S | undefined => (p === key ? t : undefined);
    return summarize(diffJsonSchema(root, root, { file: ROOT, resolveOld: has(str), resolveNew: has(int) })).class;
  };
  for (const [ref, key] of [['b', 'https://ex.com/s/b'], ['https://EX.com/b', 'https://ex.com/b'], ['https:b', 'https://ex.com/s/b'], ['x\\b', 'https://ex.com/s/x/b'], ['https://ex.com/%7Eu/b', 'https://ex.com/%7Eu/b'], ['https://ex.com/%7Eu/b', 'https://ex.com/~u/b'], ['%7Eu/b', 'https://ex.com/s/%7Eu/b']] as const) {
    expect([ref, key, go(ref, key)]).toEqual([ref, key, 'breaking']);
  }
});

it('in a repository', async () => {
  const go = async (base: string): Promise<string> => {
    const r = new Repo();
    r.write(ROOT, { $schema: D20, $id: `${base}customer`, properties: { address: { $ref: 'address' } } });
    const write = (type: unknown): void => void r.write('lib/address.yaml', stringify({ $id: `${base}address`, properties: { zip: { type } } })).commit();
    write(['string', 'integer']);
    write('string');
    const got = await check(r.dir, '--base', 'HEAD~1');
    return `${got.result} ${got.changes.map((c) => c.rule).join()}`;
  };
  expect(await Promise.all(BASES.map(go))).toEqual(BASES.map(() => 'breaking JS005'));
});
