import { existsSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runDiff } from '../src/check.js';
import { check, CLI, cli, Repo, ROOT, run } from './helpers.js';

const S7 = 'http://json-schema.org/draft-07/schema#';
const schema = (...names: string[]): object => ({ $schema: S7, type: 'object', properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])) });

describe('check', () => {
  it('compares the working tree with the merge base, and follows a rename', async () => {
    const r = new Repo();
    r.write('old/name.schema.json', schema('a', 'b', 'c', 'd', 'e')).write('plain.json', schema('a')).write('other.json', { $schema: 'https://json.schemastore.org/x' });
    r.write('gone.schema.json', { title: 'nothing like the others', enum: [1, 2, 3] });
    r.commit();
    r.git('checkout', '-q', '-b', 'topic');
    // On main only: must not be reported, because the merge base is used.
    r.git('checkout', '-q', 'main');
    r.write('plain.json', schema('a', 'new-on-main')).commit();
    r.git('checkout', '-q', 'topic');
    r.write('new/.keep', '');
    renameSync(join(r.dir, 'old/name.schema.json'), join(r.dir, 'new/name.schema.json'));
    r.write('new/name.schema.json', schema('a', 'b', 'c', 'd'));
    r.git('rm', '-q', 'gone.schema.json');
    const status = r.git('status', '--porcelain');
    const got = await check(r.dir, '--base', 'main');
    expect(got.rules).toEqual(['JS001 new/name.schema.json', 'JS016 gone.schema.json', 'JS021 new/name.schema.json']);
    expect([got.code, got.checked, got.found]).toEqual([1, 3, 3]);
    expect(r.git('status', '--porcelain')).toBe(status);
    r.commit();
    expect((await check(r.dir, '--base', 'main', '--head', 'topic')).rules).toEqual(got.rules);
  });

  it('reports a change in a shared file where it is used, also when the user file did not change', async () => {
    const r = new Repo();
    r.write('use.schema.json', { properties: { a: { $ref: 'lib/common.json#/$defs/x' } } }).write('lib/common.json', { $defs: { x: { type: 'string' } } });
    const base = r.commit();
    r.write('lib/common.json', { $defs: { x: { type: 'integer' } } });
    const got = await check(r.dir, '--base', base);
    expect(got.changes.map((c) => `${c.rule} ${c.file} ${c.pointer}`)).toEqual(['JS005 use.schema.json /properties/a/type']);
  });

  it('checks dbt files under a project only, and follows a YAML rename', async () => {
    const r = new Repo();
    const y = 'version: 2\nmodels:\n  - name: m\n    config: {contract: {enforced: true}}\n    columns:\n      - name: id\n      - name: gone\n';
    r.write('p/dbt_project.yml', 'name: p\nmodels:\n  p: {}\n').write('p/models/a.yml', y).write('p/models/m.sql', 'select 1').write('elsewhere/a.yml', y).write('p/target/x.yml', y);
    const base = r.commit();
    r.git('mv', 'p/models/a.yml', 'p/models/b.yml');
    r.write('p/models/b.yml', y.replace('      - name: gone\n', '')).write('elsewhere/a.yml', 'models: []').write('p/target/x.yml', 'models: []');
    const got = await check(r.dir, '--base', base);
    expect(got.rules).toEqual(['DBT003 p/models/b.yml']);
    // b.yml and dbt_project.yml
    expect([got.checked, got.found]).toEqual([2, 2]);
  });

  it('has the documented exit codes', async () => {
    const r = new Repo();
    r.write('a.schema.json', { type: 'string' });
    const base = r.commit();
    expect((await cli(r.dir, 'check', '--base', base)).code).toBe(0);
    r.write('a.schema.json', {});
    expect((await cli(r.dir, 'check', '--base', base)).code).toBe(0);
    expect((await cli(r.dir, 'check', '--base', base, '--strict')).code).toBe(1);
    r.write('a.schema.json', { type: 'string', not: {} });
    expect((await cli(r.dir, 'check', '--base', base)).code).toBe(2);
    r.write('a.schema.json', { type: 'null', not: {} });
    expect((await cli(r.dir, 'check', '--base', base)).code).toBe(1);
    r.write('a.schema.json', '{');
    const broken = await cli(r.dir, 'check', '--base', base);
    expect(broken.code).toBe(2);
    expect(broken.out).toMatch(/JS902[\s\S]*Skipped:\n {2}a\.schema\.json: could not be parsed[^\n]*\nchecked 0 of 1 files\n$/);
    const fixed = r.commit();
    r.write('a.schema.json', {});
    expect((await check(r.dir, '--base', fixed)).changes.map((c) => c.message)).toEqual(['The old revision could not be parsed: not valid JSON.']);
    for (const args of [['check'], ['check', '--base', 'nope'], ['check', '--nope'], ['nope'], [], ['diff', 'a'], ['check', '--base', base, '--format', 'x']]) {
      expect((await cli(r.dir, ...args)).code).toBe(3);
    }
  });

  it('refuses a ref that looks like an option', async () => {
    const r = new Repo();
    r.write('a.schema.json', {}).commit();
    for (const flag of ['--base', '--head']) {
      const got = await cli(r.dir, 'check', '--base=HEAD', `${flag}=--output=pwned`);
      expect([got.code, got.err]).toEqual([3, expect.stringContaining('cannot begin with "-"')]);
    }
    expect(existsSync(join(r.dir, 'pwned'))).toBe(false);
  });

  it('finds the default base', async () => {
    const r = new Repo();
    const base = r.write('a.schema.json', schema('a', 'b')).commit();
    r.git('update-ref', 'refs/remotes/origin/master', base);
    r.write('a.schema.json', schema('a')).commit();
    expect((await check(r.dir)).rules).toEqual(['JS001 a.schema.json']);
  });

  it('says so when there is nothing to check', async () => {
    const r = new Repo();
    r.write('a.txt', 'x').commit();
    for (const format of ['text', 'markdown']) {
      const got = await cli(r.dir, 'check', '--base', 'HEAD', '--format', format);
      expect(got.code).toBe(0);
      expect(got.out).toContain('Nothing was checked.');
      expect(got.out).not.toMatch(/no (breaking|schema) changes/i);
      expect(got.out.trimEnd().endsWith('checked 0 of 0 files')).toBe(true);
    }
  });

  it('takes globs, and checks only the current folder', async () => {
    const r = new Repo();
    r.write('one/s/a.json', schema('a')).write('two/b.schema.json', schema('a')).write('one/.keep', '');
    const base = r.commit();
    r.write('one/s/a.json', schema()).write('two/b.schema.json', schema());
    expect((await check(join(r.dir, 'one'), '--base', base, '--schemas', 's/*.json')).rules).toEqual(['JS001 one/s/a.json']);
    expect((await check(r.dir, '--base', base, '--schemas', '**/b.*', '--schemas', 'one/**')).rules).toEqual(['JS001 one/s/a.json', 'JS001 two/b.schema.json']);
  });

  it('never compares numbers it cannot represent, and never follows a symbolic link', async () => {
    const r = new Repo();
    r.write('n.schema.json', '{"maximum": 9007199254740993}').write('l.schema.json', {});
    const base = r.commit();
    r.write('n.schema.json', '{"maximum": 9007199254740992}');
    r.git('rm', '-q', 'l.schema.json');
    symlinkSync('/etc/hosts', join(r.dir, 'l.schema.json'));
    const got = await check(r.dir, '--base', base);
    expect(got.rules).toEqual(['JS900 n.schema.json', 'JS902 l.schema.json']);
    expect(got.code).toBe(2);
  });

  it('survives hostile file names', async () => {
    const r = new Repo();
    const names = ['$(touch pwned).schema.json', '-rf.schema.json', 'a\n::error::x.schema.json', '@all `b` <img src=x>.schema.json', '\u00fcn\u00ef "q".schema.json', '##[error]z.schema.json'];
    for (const n of names) r.write(n, schema('a'));
    const base = r.commit();
    for (const n of names) r.write(n, schema());
    const got = await check(r.dir, '--base', base);
    expect(got.changes.map((c) => c.file).sort()).toEqual([...names].sort());
    expect(existsSync(join(r.dir, 'pwned'))).toBe(false);
    const text = await cli(r.dir, 'check', '--base', base);
    expect(text.out).not.toMatch(/^\s*::/m);
    expect(text.out).not.toContain('##[');
  });
});

describe('diff', () => {
  it('compares two files and their relative $ref', async () => {
    const r = new Repo();
    r.write('v1/a.json', { $ref: 'b.json' }).write('v1/b.json', schema('x')).write('v2/a.json', { $ref: 'b.json' }).write('v2/b.json', schema());
    const got = await cli(r.dir, 'diff', 'v1/a.json', 'v2/a.json');
    expect(got.code).toBe(1);
    expect(got.out).toMatch(/JS001[\s\S]*checked 1 of 1 files\n$/);
    expect((await cli(r.dir, 'diff', 'v1/a.json', 'none.json')).code).toBe(3);
  });
});

it('diff and check make no network call', async () => {
  const r = new Repo();
  r.write('a.schema.json', { $ref: 'https://example.com/a.json' }).write('b.json', { $ref: 'https://example.com/b.json' });
  const base = r.commit();
  r.write('a.schema.json', { $ref: 'https://example.com/b.json' });
  const log = join(r.dir, 'network.log');
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(join(ROOT, 'test/no-network.mjs')).href}`, NETWORK_LOG: log };
  expect((await run(CLI, ['check', '--base', base], r.dir, env)).code).toBe(2);
  expect((await run(CLI, ['diff', 'a.schema.json', 'b.json'], r.dir, env)).code).toBe(0);
  expect(existsSync(log)).toBe(false);
  // The guard itself works.
  r.write('probe.mjs', 'try { await fetch("http://127.0.0.1:9"); } catch {}\nimport net from "node:net"; try { net.connect(9, "127.0.0.1"); } catch {}');
  await run(join(r.dir, 'probe.mjs'), [], r.dir, env);
  expect(readFileSync(log, 'utf8')).toBe('fetch\nconnect\n');
});

it('sees a change behind a $ref in an unchanged YAML schema', async () => {
  const r = new Repo();
  r.write('a.yaml', 'properties:\n  m: {$ref: d.json}\n').write('d.json', { type: 'number' }).commit();
  r.write('d.json', { type: 'integer' }).commit();
  const got = await check(r.dir, '--base', 'HEAD~1', '--schemas', 'a.yaml');
  expect([got.rules, got.code, got.skipped]).toEqual([['JS005 a.yaml'], 1, []]);
});

it('is JS904 when a YAML schema has a value that JSON cannot hold', async () => {
  const r = new Repo();
  r.write('a.schema.yaml', 'const: "2020-01-01"\n').commit();
  r.write('a.schema.yaml', 'const: 2020-01-01\n').commit();
  const got = await check(r.dir, '--base', 'HEAD~1');
  expect([got.rules, got.code]).toEqual([['JS904 a.schema.yaml'], 2]);
});

it('compares unused definitions with --definitions public and says so in the output', async () => {
  const r = new Repo();
  r.write('a.schema.json', { $defs: { keep: { type: 'string' }, drop: { type: 'string' } } });
  const base = r.commit();
  r.write('a.schema.json', { $defs: { keep: { type: 'integer' } } });
  expect((await cli(r.dir, 'check', '--base', base)).code).toBe(2);
  const pub = await cli(r.dir, 'check', '--base', base, '--definitions', 'public');
  expect(pub.code).toBe(1);
  expect(pub.out).toContain('JS005');
  expect(pub.out).toContain('JS022');
  expect(pub.out).toContain('Definitions are treated as public (--definitions public)');
  expect((await cli(r.dir, 'check', '--base', base, '--definitions', 'nope')).code).toBe(3);
  expect((await cli(r.dir, 'check', '--base', base, '--definitions', '')).code).toBe(3);

  r.write('old.json', { $defs: { d: { type: 'string' } } }).write('new.json', { $defs: { d: { type: 'integer' } } });
  const d = await cli(r.dir, 'diff', 'old.json', 'new.json', '--definitions', 'public');
  expect(d.code).toBe(1);
  expect(d.out).toContain('JS005');
  expect(d.out).toContain('--definitions public');
  expect((await cli(r.dir, 'diff', 'old.json', 'new.json', '--definitions', 'nope')).code).toBe(3);
  expect((await cli(r.dir, 'diff', 'old.json', 'new.json', '--definitions', '')).code).toBe(3);
  expect(() => runDiff('old.json', 'new.json', r.dir, 'nope')).toThrow(/Unknown --definitions/);
  expect(() => runDiff('old.json', 'new.json', r.dir, '')).toThrow(/Unknown --definitions/);
});
