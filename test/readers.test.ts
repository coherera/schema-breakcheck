import { Ajv } from 'ajv';
import { describe, expect, it } from 'vitest';
import { Targets } from '../src/check.js';
import { diffSchemas } from '../src/json-schema.js';
import { summarize } from '../src/index.js';
import { fuzzReaders } from './fuzz/readers.mjs';
import { check, Repo } from './helpers.js';

/* One reference, and several files that it can mean. Which one it is depends on who reads it. */
type S = Record<string, unknown>;
type Files = Record<string, S>;
const p = (t: S): S => ({ properties: { p: t } });
const [any, str, int] = [{}, { type: 'string' }, { type: 'integer' }];
const link = ($ref: string, id?: string): S => ({ $schema: 'http://json-schema.org/draft-07/schema#', ...(id ? { $id: id } : {}), properties: { k: { $ref } } });

const verdict = (root: string, old: Files, now: Files): string => {
  const finder = (f: Files): Targets => new Targets((x) => (f[x] === undefined ? undefined : JSON.stringify(f[x])), () => Object.keys(f));
  return summarize(diffSchemas(old[root], now[root], { file: root, old: finder(old), now: finder(now) })).class;
};

describe('several files that differ have the address, and there is a file next to the schema', () => {
  const cases: [string, S, string, string, string][] = [
    ['https', link('b.json', 'https://ex.com/s/a.json'), 'https://ex.com/s/b.json', 'https://ex.com/s/%62.json', 's/b.json'],
    ['res:', link('../b.json', 'res:a'), 'res:b.json', 'res:../b.json', 'b.json'],
    ['urn:', link('b.json', 'urn:ex:s/a.json'), 'urn:ex:s/b.json', 'urn:ex:s/%62.json', 's/b.json'],
  ];
  const files = (root: S, one: string, other: string, next: string, t: S): Files => ({
    's/a.schema.json': root, 'lib/t7.json': { $id: one, ...p(t) }, 'lib/t9.json': { $id: other, ...p({ maxLength: 3 }) }, [next]: p(any),
  });
  it.each(cases)('%s: a change in one of them is unknown on the command line', async (_, root, one, other, next) => {
    const repo = new Repo();
    for (const [path, v] of Object.entries(files(root, one, other, next, any))) repo.write(path, v);
    const base = repo.commit();
    for (const [path, v] of Object.entries(files(root, one, other, next, int))) repo.write(path, v);
    repo.commit();
    const { result, code } = await check(repo.dir, '--base', base);
    expect([result, code]).toEqual(['unknown', 2]);
  });
  it('ajv takes the one in lib', () => {
    const judge = (t: S): unknown => {
      const ajv = new Ajv({ strict: false, logger: false });
      ajv.addSchema({ $id: 'https://ex.com/s/b.json', ...p(t) });
      ajv.addSchema({ $id: 'https://ex.com/s/%62.json', ...p({ maxLength: 3 }) });
      return ajv.compile(link('b.json', 'https://ex.com/s/a.json'))({ k: { p: 'x' } });
    };
    expect([judge(any), judge(int)]).toEqual([true, false]);
  });
  it('the file next to the schema can be one of them', () => {
    const id = { $id: 'https://ex.com/s/b.json' };
    const at = (t: S): Files => ({ 's/a.json': link('b.json', 'https://ex.com/s/a.json'), 's/b.json': { ...id, ...p(str) }, 'other/b.json': { ...id, ...p(t) } });
    expect(verdict('s/a.json', at(any), at(int))).toBe('unknown');
  });
  it('what gets narrower in the file next to the schema stays breaking', () => {
    const [, root, one, other] = cases[0] as [string, S, string, string, string];
    const at = (t: S): Files => ({ ...files(root, one, other, 's/b.json', any), 's/b.json': p(t) });
    expect(verdict('s/a.schema.json', at(any), at(int))).toBe('breaking');
  });
  it('one file has the address by its path, and another as its $id', () => {
    const at = (t: S): Files => ({ 'in/a.json': link('b.json', './a.json'), 'in/b.json': p(t), 'b.json': { $id: 'in/b.json', ...p(any) } });
    expect(verdict('in/a.json', at(any), at(int))).toBe('unknown');
  });
  it('in a file with the name under a keyword that no draft has', () => {
    const url = 'https://ex.com/s/';
    const at = (t: S): Files => ({ 'a.json': link('b.json', `${url}a.json`), 'b.json': { $id: `${url}b.json`, ...p(any) }, 'parts.json': { 'x-parts': { x: { $id: `${url}b.json`, ...p(t) } } } });
    expect(verdict('a.json', at(any), at(int))).toBe('unknown');
  });
  it('a name that climbs out of the repository is not the one without the climb', () => {
    const at = (t: S): Files => ({ 'in/deep/a.json': link('../b.json', 'a.json'), 'in/b.json': { $id: 'b.json', ...p(any) }, 'defs.json': { definitions: { x: { $id: '../b.json', ...p(t) } } } });
    expect(verdict('in/deep/a.json', at(any), at(int))).toBe('unknown');
  });
  it('but not when a schema in the same file has the name, and another file has it as its $id', () => {
    const url = 'https://ex.com/s/';
    const at = (t: S): Files => ({ 'a.json': { ...link('b.json', `${url}a.json`), definitions: { x: { $id: `${url}b.json`, ...p(any) } } }, 'b.json': { $id: `${url}b.json`, ...p(t) }, 'c.json': { $id: `${url}b.json`, ...p(any) }, 'd.json': { 'x-parts': { x: { $id: `${url}b.json`, ...p(t) } } } });
    expect(verdict('a.json', at(any), at(int))).toBe('safe');
  });
  it('a schema in the same file has the name only with a slash in front, which is another name for some', () => {
    const at = (own: string, ref: string, id: string) => (t: S): Files => ({ 'in/a.json': { ...link(ref), definitions: { x: { $id: own, ...p(any) } } }, 'c.json': { $id: id, ...p(t) } });
    for (const files of [at('/in/b.json', 'b.json', 'in/b.json'), at('b.json', '/in/b.json', '/in/b.json')]) expect(verdict('in/a.json', files(any), files(int))).toBe('unknown');
    const plain = at('b.json', 'b.json', 'in/b.json');
    expect(verdict('in/a.json', plain(any), plain(int))).toBe('safe');
  });
  it('but below a full URL a slash in front leads to one URL, and the schema in the same file is the one', () => {
    const url = 'https://ex.com/';
    const at = (t?: S): Files => ({ 'a.json': { ...link('/b.json', `${url}s/a.json`), definitions: { x: { $id: `${url}b.json`, ...p(any) } } }, ...(t ? { 'c.json': { definitions: { x: { $id: `${url}b.json`, ...p(t) } } } } : {}) });
    for (const [before, after] of [[any, int], [undefined, int], [int, undefined]]) expect(verdict('a.json', at(before), at(after))).toBe('safe');
  });
  it('a schema in the start file has the path of a file as its $id', () => {
    for (const id of ['b.json', '/in/b.json']) for (const top of [undefined, 'a.json']) {
      const at = (t: S): Files => ({ 'in/a.json': { ...link('b.json', top), definitions: { x: { $id: id, ...p(any) } } }, 'in/b.json': p(t) });
      expect(verdict('in/a.json', at(any), at(int))).toBe('unknown');
    }
  });
  it('files with one text and one address stay one', () => {
    const id = { $id: 'https://ex.com/s/b.json' };
    const at = (more: S): Files => ({ 's/a.json': { ...link('b.json', 'https://ex.com/s/a.json'), ...more }, 'v/b.json': { ...id, ...p(str) }, 'w/b.json': { ...id, ...p(str) }, 's/b.json': p(any) });
    expect(verdict('s/a.json', at({}), at({ title: 'x' }))).toBe('safe');
  });
});

describe('a relative $id at the top of a file, which some validators take for the whole name', () => {
  it('in the start file: the reference can start from the top of the repository, on the command line', async () => {
    const repo = new Repo();
    repo.write('in/a.schema.json', link('lib/b.json', 'a.json')).write('lib/b.json', p(any));
    const base = repo.commit();
    repo.write('lib/b.json', p(int)).commit();
    const { result, code } = await check(repo.dir, '--base', base);
    expect([result, code]).toEqual(['unknown', 2]);
  });
  it('in a schema further down, and behind another file', () => {
    const deep = (t: S): Files => ({ 'in/a.json': { $id: 'a.json', properties: { k: { $id: 'sub/k.json', properties: { v: { $ref: 'b.json' } } } } }, 'sub/b.json': p(t) });
    expect(verdict('in/a.json', deep(any), deep(int))).toBe('unknown');
    const behind = (t: S): Files => ({ 'a.json': link('in/c.json'), 'in/c.json': link('lib/b.json', 'c.json'), 'lib/b.json': p(t) });
    expect(verdict('a.json', behind(any), behind(int))).toBe('unknown');
  });
  it('in a file with a schema inside that has the name', () => {
    const inside = (id: string, t: S): S => ({ definitions: { x: { $id: id, ...p(t) } } });
    const at = (path: string, file: (t: S) => S, ref = 'b.json') => (t: S): Files => ({ 'in/a.json': link(ref, 'a.json'), 'in/b.json': p(any), 'in/lib/b.json': p(any), [path]: file(t) });
    for (const files of [
      at('shared/defs.json', (t) => inside('../b.json', t)),
      at('shared/defs.json', (t) => ({ $id: 'defs.json', ...inside('b.json', t) })),
      at('shared/defs.json', (t) => ({ $id: 'defs.json', readOnly: { $id: 'b.json', ...p(t) } })),
      at('t.json', (t) => inside('lib/b.json', t), 'lib/b.json'),
    ]) expect(verdict('in/a.json', files(any), files(int))).toBe('unknown');
  });
  it('in the start file itself, where a schema inside has the name for one reader only', () => {
    const at = (t: S): Files => ({ 'in/a.json': { ...link('b.json', 'sub/a.json'), definitions: { x: { $id: '/in/sub/b.json', ...p(any) } } }, 'sub/b.json': p(t) });
    expect(verdict('in/a.json', at(any), at(int))).toBe('unknown');
  });
  it('both readings find a file', () => {
    const at = (near: S, top: S): Files => ({ 'in/a.json': link('b.json', 'a.json'), 'in/b.json': p(near), 'b.json': p(top) });
    expect(verdict('in/a.json', at(str, any), at(str, int))).toBe('unknown');
    expect(verdict('in/a.json', at(any, str), at(int, str))).toBe('breaking');
  });
  it('in another file, which then has the name of the file next to the schema', () => {
    const at = (t: S): Files => ({ 'in/a.json': link('b.json'), 'in/b.json': p(str), 'other/t.json': { $id: 'in/b.json', ...p(t) } });
    expect(verdict('in/a.json', at(any), at(int))).toBe('unknown');
  });
  it.each<[string, Files]>([
    ['folders with versions, each file named by its file name', { 'v1/a.json': link('b.json', 'a.json'), 'v1/b.json': { $id: 'b.json', ...p(str) }, 'v2/a.json': link('b.json', 'a.json'), 'v2/b.json': { $id: 'b.json', ...p(int) } }],
    ['named by the path from the top', { 'v1/a.json': link('b.json', 'v1/a.json'), 'v1/b.json': { $id: 'v1/b.json', ...p(str) } }],
    ['named by the path from the top, without a name in the other', { 'v1/a.json': link('b.json', 'v1/a.json'), 'v1/b.json': p(str) }],
    ['no other file with that name', { 'v1/a.json': link('b.json', 'a.json'), 'v1/b.json': p(str), 'c.json': p(int) }],
    ['no $id at all', { 'v1/a.json': link('b.json'), 'v1/b.json': p(str), 'b.json': p(int) }],
  ])('leaves a safe change safe: %s', (_, files) => {
    expect(verdict('v1/a.json', files, { ...files, 'v1/a.json': { ...(files['v1/a.json'] as S), title: 'x' } })).toBe('safe');
    expect(verdict('v1/a.json', files, { ...files, 'v1/b.json': { ...(files['v1/b.json'] as S), ...p({ type: 'boolean' }) } })).toBe('breaking');
  });
});

describe('random repositories, with ajv as each of the readers', () => {
  const tool = { diffSchemas, Targets, summarize };
  it.each([1, 2, 3])('nothing that a reader rejects is safe: seed %i', (seed) => {
    const got = fuzzReaders(tool, { pairs: 4_500, seed, show: 1 });
    expect(got.hits).toEqual([]);
    expect(got.broke).toBeGreaterThan(50);
    expect(got.verdicts.breaking).toBeGreaterThan(200);
  });
  it('finds a tool that says nothing', () => {
    expect(fuzzReaders({ ...tool, diffSchemas: () => [] }, { pairs: 500, seed: 1, show: 0 }).wrong).toBeGreaterThan(40);
  });
});
