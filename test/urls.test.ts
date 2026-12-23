import { describe, expect, it } from 'vitest';
import { Targets } from '../src/check.js';
import { diffJsonSchema, summarize } from '../src/index.js';
import { diffSchemas } from '../src/json-schema.js';
import { check, Repo } from './helpers.js';

/*
 * One address can be written in many ways. Where a reference meets an `$id` or the name of a file, the tool compares
 * what they mean. Two that are the same are followed, and of two that may be the same it says that it does not know.
 */
type S = Record<string, unknown>;
type Files = Record<string, unknown>;

const D7 = 'http://json-schema.org/draft-07/schema#';
const [str, int] = [{ type: 'string' }, { type: 'integer' }];
const ROOT = 'a.schema.json';
const root = ($ref: string, more: S = {}): S => ({ $schema: D7, properties: { v: { $ref } }, ...more });

const finder = (f: Files): Targets => new Targets((p) => (f[p] === undefined ? undefined : JSON.stringify(f[p])), () => Object.keys(f));
const diff = (old: Files, now: Files): string[] => diffSchemas(old[ROOT], now[ROOT], { file: ROOT, old: finder(old), now: finder(now) }).map((c) => `${c.rule} ${c.class}`);
const verdict = (old: Files, now: Files): string => summarize(diffSchemas(old[ROOT], now[ROOT], { file: ROOT, old: finder(old), now: finder(now) })).class;

/** `$ref` in the root and `$id` in another file, whose type gets narrower. */
function says($ref: string, $id: string): string {
  const files = (t: S): Files => ({ [ROOT]: root($ref), 'x/other.json': { $id, ...t } });
  expect(diff(files(str), files(str))).toEqual([]);
  return verdict(files(str), files(int));
}

const SAME: [string, string][] = [
  ['https://ex.com/%7Eu/b.json', 'https://ex.com/~u/b.json'],
  ['https://ex.com/%62.json', 'https://ex.com/b.json'],
  ['https://ex.com/a%2fb', 'https://ex.com/a%2Fb'],
  ['https://ex.com/a|b', 'https://ex.com/a%7Cb'],
  ['https://ex.com/a b', 'https://ex.com/a%20b'],
  ['https://ex.com/\u00e9', 'https://ex.com/%c3%a9'],
  ['https://ex.com/x/../b', 'https://ex.com/./b'],
  ['https://ex.com/x/%2e%2E/b', 'https://ex.com/b'],
  ['HTTPS://EX.com/b', 'https://ex.com/b'],
  ['https://ex.com:443/b', 'https://ex.com/b'],
  ['https://ex.com', 'https://ex.com/'],
  ['https://ex.com/b#', 'https://ex.com/b'],
  ['foo://EX.com/%7Eb', 'FOO://ex.com/~b'],
  ['foo://ex.com', 'foo://ex.com/'],
  ['urn:example:%7Eb', 'URN:example:~b'],
  ['https://ex.com:port/b', 'https://ex.com:port/b'],
  ['x/b%40c.json', 'b@c.json'],
];
const MAYBE: [string, string][] = [
  ['https://ex.com/B', 'https://ex.com/b'],
  ['urn:Example:b', 'urn:example:b'],
  ['http://ex.com/b', 'https://ex.com/b'],
  ['//ex.com/b', 'https://ex.com/b'],
  ['https://ex.com/a@b', 'https://ex.com/a%40b'],
  ['https://ex.com/a/b', 'https://ex.com/a%2Fb'],
  ['https://ex.com/b?', 'https://ex.com/b'],
  ['https://ex.com./b', 'https://ex.com/b'],
  ['https://ex.com/\u00e9', 'https://ex.com/e\u0301'],
  ['https://ex.com:Port/b', 'https://ex.com:port/b'],
  ['b.json', 'b.json'],
  ['./b.json', 'b.json'],
];
const OTHER: [string, string][] = [
  ['https://ex.com/b.json', 'https://ex.com/c.json'],
  ['https://ex.com/b.json', 'https://ex.org/b.json'],
  ['https://ex.com/v1/b.json', 'https://ex.com/v2/b.json'],
  ['https://ex.com:8443/b', 'https://ex.com/b'],
  ['https://ex.com/b?v=1', 'https://ex.com/b?v=2'],
  ['https://ex.com/%257Eb', 'https://ex.com/~b'],
  ['b.json', 'https://ex.com/b.json'],
];

describe('a $ref and an $id', () => {
  it.each(SAME)('%s is %s', (a, b) => expect([says(a, b), says(b, a)]).toEqual(b.startsWith('b@') ? ['breaking', expect.any(String)] : ['breaking', 'breaking']));
  it.each(MAYBE)('%s may be %s', (a, b) => expect([says(a, b), says(b, a)]).toEqual(['unknown', 'unknown']));
  it.each(OTHER)('%s is not %s', (a, b) => expect([says(a, b), says(b, a)]).toEqual(['safe', 'safe']));

  it('in the same file, and without a list of files', () => {
    const f = ($ref: string, $id: string, t: S): S => root($ref, { definitions: { d: { $id, ...t } } });
    const go = (a: string, b: string): string => summarize(diffJsonSchema({ ...f(a, b, str), title: 'a' }, { ...f(a, b, str), title: 'b' })).class;
    expect([go('https://ex.com/%7Eb', 'https://ex.com/~b'), go('https://ex.com/a@b', 'https://ex.com/a%40b'), go('https://ex.com/a', 'https://ex.com/b')]).toEqual(['safe', 'unknown', 'safe']);
    expect(summarize(diffJsonSchema(f('https://ex.com/%7Eb', 'https://ex.com/~b', str), f('https://ex.com/%7Eb', 'https://ex.com/~b', int))).class).toBe('breaking');
  });

  it('a file that only a reference in the other file leads to', () => {
    const files = (t: S): Files => ({ [ROOT]: root('http://ex.com/b'), 'x/b.json': { $id: 'https://ex.com/b', properties: { c: { $ref: 'c.json' } } }, 'x/c.json': t });
    expect(verdict(files(str), files(int))).toBe('unknown');
  });

  it('a name inside the other file', () => {
    const files = ($ref: string, t: S): Files => ({ [ROOT]: root($ref), 'x/b.json': { $id: 'https://ex.com/~u/b', definitions: { d: { $id: 'd', ...t } } } });
    const go = (ref: string): string => verdict(files(ref, str), files(ref, int));
    expect([go('https://ex.com/%7Eu/d'), go('https://ex.com/%7Eu/b#/definitions/d'), go('https://ex.com/~U/d'), go('http://ex.com/~u/b#/definitions/d')]).toEqual(['breaking', 'breaking', 'unknown', 'unknown']);
  });

  it('gives a function that finds files the address as it was given before', () => {
    const asked: string[] = [];
    const resolveOld = (p: string): unknown => void asked.push(p);
    diffJsonSchema(root('https://ex.com/a|b'), root('https://ex.com/a|b', { title: 'x' }), { resolveOld, resolveNew: resolveOld });
    expect(asked).toContain('https://ex.com/a|b');
    diffJsonSchema(root('https://ex.com:port/b|c'), root('https://ex.com:port/b|c', { title: 'x' }), { resolveOld, resolveNew: resolveOld });
    expect(asked).toContain('https://ex.com:port/b|c');
  });
});

describe('a $ref and the name of a file', () => {
  const go = ($ref: string, file: string): string => verdict({ [ROOT]: root($ref), [file]: str }, { [ROOT]: root($ref), [file]: int });
  it('is the same', () => {
    for (const [ref, file] of [['b%40c.json', 'b@c.json'], ['%62.json', 'b.json'], ['x/../b.json', 'b.json'], ['/x/b.json', 'x/b.json'], ['b c.json', 'b c.json'], ['b%zz%20c.json', 'b%zz c.json']] as const) expect([ref, go(ref, file)]).toEqual([ref, 'breaking']);
  });
  it('may be the same', () => {
    for (const [ref, file] of [['B.json', 'b.json'], ['\u00e9.json', 'e\u0301.json'], ['b.json?v=2', 'b.json']] as const) expect([ref, go(ref, file)]).toEqual([ref, 'unknown']);
  });
  it('is another', () => {
    for (const [ref, file] of [['b.json', 'x/b.json'], ['x/b.json', 'b.json'], ['b', 'b.json']] as const) expect([ref, go(ref, file)]).toEqual([ref, 'safe']);
  });
});

it('a file with more names than the tool reads may have any name', () => {
  const nest = (n: number, t: S): S => (n === 0 ? { id: 'https://ex.com/b', ...t } : { id: `https://n${n}.ex.com/`, properties: { a: nest(n - 1, t) } });
  const files = (t: S): Files => ({ [ROOT]: root('https://ex.com/b', { $schema: 'http://json-schema.org/draft-06/schema#' }), 'x.json': { definitions: { a: nest(40, t) } } });
  expect(verdict(files(str), files(int))).toBe('unknown');
});

it('in a repository', async () => {
  const go = async (files: (t: S) => Files): Promise<string> => {
    const r = new Repo();
    for (const [p, c] of Object.entries(files(str))) r.write(p, c);
    r.commit();
    for (const [p, c] of Object.entries(files(int))) r.write(p, c);
    r.commit();
    return (await check(r.dir, '--base', 'HEAD~1')).result;
  };
  expect(await Promise.all([
    go((t) => ({ [ROOT]: root('https://ex.com/%7Eu/b.json'), 'b.json': { $id: 'https://ex.com/~u/b.json', ...t } })),
    go((t) => ({ [ROOT]: root('http://ex.com/b.json'), 'b.json': { $id: 'https://ex.com/b.json', ...t } })),
    go((t) => ({ [ROOT]: root('\u00e9.json'), 'e\u0301.json': t })),
    go((t) => ({ [ROOT]: root('https://ex.com/c.json'), 'b.json': { $id: 'https://ex.com/b.json', ...t } })),
  ])).toEqual(['breaking', 'unknown', process.platform === 'darwin' ? expect.any(String) : 'unknown', 'safe']);
});
