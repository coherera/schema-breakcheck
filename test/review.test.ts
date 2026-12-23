import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffDbt, diffJsonSchema } from '../src/index.js';
import { check, cli, Repo } from './helpers.js';

type Files = Record<string, unknown>;
type S = Record<string, unknown>;

/** Commits `old`, then `now` (undefined removes a file), and returns "rule class file". */
async function run(old: Files, now: Files, ...args: string[]): Promise<string[]> {
  const r = new Repo();
  for (const [p, c] of Object.entries(old)) r.write(p, c);
  r.commit();
  for (const [p, c] of Object.entries(now)) {
    if (c === undefined) r.git('rm', '-q', p);
    else r.write(p, c);
  }
  r.commit();
  return (await check(r.dir, '--base', 'HEAD~1', '--head', 'HEAD', ...args)).rules;
}

describe('a $ref to a file in the repository is resolved', () => {
  const use = (ref: string, id?: string): S => ({ ...(id ? { $id: id } : {}), properties: { m: { $ref: ref } } });
  const defs = (type: string, id?: string): S => ({ ...(id ? { $id: id } : {}), definitions: { money: { type } } });

  it('by an absolute URL equal to its $id', async () => {
    const id = 'https://example.com/defs.json';
    expect(await run({ 'a.schema.json': use(`${id}#/definitions/money`), 'lib/x.json': defs('number', id) }, { 'lib/x.json': defs('integer', id) })).toEqual(['JS005 a.schema.json']);
  });
  it('by a relative reference that its $id turns into that URL', async () => {
    const a = use('defs.json#/definitions/money', 'https://example.com/s/a.json');
    expect(await run({ 'a.schema.json': a, 'lib/x.json': defs('number', 'https://example.com/s/defs.json') }, { 'lib/x.json': defs('integer', 'https://example.com/s/defs.json') })).toEqual(['JS005 a.schema.json']);
  });
  it('when it is YAML, also by $id', async () => {
    expect(await run({ 'a.schema.json': use('defs.yaml#/money'), 'defs.yaml': 'money:\n  type: number\n' }, { 'defs.yaml': 'money:\n  type: integer\n' })).toEqual(['JS005 a.schema.json']);
    const y = (t: string): string => `$id: https://example.com/d\nmoney:\n  type: ${t}\n`;
    expect(await run({ 'a.schema.json': use('https://example.com/d#/money'), 'lib/d.yml': y('number') }, { 'lib/d.yml': y('integer') })).toEqual(['JS005 a.schema.json']);
  });
  it('when it is outside the globs, the folder or the usual names', async () => {
    const r = new Repo();
    r.write('in/a.schema.json', use('../dist/defs.txt#/definitions/money')).write('dist/defs.txt', defs('number')).commit();
    r.write('dist/defs.txt', defs('integer')).commit();
    expect((await check(join(r.dir, 'in'), '--base', 'HEAD~1', '--schemas', '*.schema.json')).rules).toEqual(['JS005 in/a.schema.json']);
    expect(await run({ 'a/a.schema.json': use('/lib/defs.json#/definitions/money'), 'lib/defs.json': defs('number') }, { 'lib/defs.json': defs('integer') })).toEqual(['JS005 a/a.schema.json']);
  });
  it('through a symbolic link', async () => {
    const r = new Repo();
    r.write('real/defs.json', defs('number')).write('a.schema.json', use('link/defs.json#/definitions/money'));
    symlinkSync('real', join(r.dir, 'link'));
    r.commit();
    r.write('real/defs.json', defs('integer')).commit();
    expect((await check(r.dir, '--base', 'HEAD~1')).rules).toEqual(['JS005 a.schema.json']);
  });
  it('is unknown when the target changed and cannot be read, or two files share the $id', async () => {
    expect(await run({ 'a.schema.json': use('defs.txt'), 'defs.txt': 'one' }, { 'defs.txt': 'two' })).toEqual(['JS901 a.schema.json']);
    const id = 'https://example.com/defs.json';
    const old = { 'a.schema.json': use(`${id}#/definitions/money`), 'x.json': defs('number', id), 'y.json': defs('string', id) };
    expect(await run(old, { 'x.json': defs('integer', id) })).toEqual(['JS901 a.schema.json']);
    expect(await run(old, { 'z.txt': 'z' })).toEqual([]);
  });
  it('compares numbers JavaScript would round in the target too', async () => {
    expect(await run({ 'a.schema.json': use('d.json'), 'd.json': '{"maximum": 9007199254740993}' }, { 'd.json': '{"maximum": 9007199254740992}' })).toEqual(['JS900 a.schema.json']);
  });
  it('an unchanged external reference stays as it is', async () => {
    const a = use('https://elsewhere.test/x.json');
    expect(await run({ 'a.schema.json': a, 'b.json': defs('number') }, { 'b.json': defs('integer') })).toEqual([]);
  });
});

it('a moved schema file is compared, and the move is a warning', async () => {
  const s = (...n: string[]): S => ({ type: 'object', properties: Object.fromEntries(n.map((x) => [x, { type: 'string' }])) });
  expect(await run({ 'order.schema.json': s('a', 'b', 'c', 'd') }, { 'order.schema.json': undefined, 'v2/order-v2.schema.json': s('a', 'b', 'c', 'd') })).toEqual(['JS021 v2/order-v2.schema.json']);
  expect(await run({ 'order.schema.json': s('a', 'b', 'c', 'd') }, { 'order.schema.json': undefined, 'v2/o.schema.json': s('a', 'b', 'c') })).toEqual(['JS001 v2/o.schema.json', 'JS021 v2/o.schema.json']);
  expect(await run({ 'order.schema.json': s('a', 'b', 'c', 'd') }, { 'order.schema.json': undefined, 'x.schema.json': { enum: [1] } })).toEqual(['JS016 order.schema.json']);
});

describe('dbt project', () => {
  const yml = (name = 'orders', more = ''): string => `models:\n  - name: ${name}\n${more}    columns:\n      - name: id\n`;
  const base = { 'dbt_project.yml': 'name: p\n', 'models/orders.sql': 'select 1', 'models/orders.yml': yml() };

  it('DBT001 the model file is gone while the YAML stays', async () => {
    expect(await run(base, { 'models/orders.sql': undefined })).toEqual(['DBT001 models/orders.yml']);
    expect(await run(base, { 'models/orders.sql': undefined, 'models/sub/orders.py': 'x' })).toEqual([]);
    const versions = yml('orders', '    versions:\n      - v: 1\n      - v: 2\n        defined_in: two\n');
    const old = { ...base, 'models/orders.yml': versions, 'models/orders.sql': 'x', 'models/orders_v1.sql': 'x', 'models/two.sql': 'x' };
    expect(await run(old, { 'models/two.sql': undefined })).toEqual(['DBT001 models/orders.yml']);
    expect(await run({ ...base, 'models/orders.sql': 'x' }, { 'models/orders.yml': yml().replace('id', 'id') })).toEqual([]);
  });
  it('DBT001 looks for model files under the model paths only', async () => {
    const gone = { 'models/orders.yml': undefined, 'models/orders.sql': undefined };
    for (const p of ['scripts/orders.py', 'macros/orders.sql', 'analyses/orders.sql', 'snapshots/orders.sql']) expect(await run({ ...base, [p]: 'x' }, gone)).toEqual(['DBT001 models/orders.yml']);
    const custom = { 'dbt_project.yml': 'name: p\nmodel-paths: ["transform/", ./more]\n', 'transform/orders.sql': 'x', 'transform/orders.yml': yml(), 'models/orders.sql': 'x' };
    expect(await run(custom, { 'transform/orders.yml': undefined, 'transform/orders.sql': undefined })).toEqual(['DBT001 transform/orders.yml']);
    expect(await run(custom, { 'transform/orders.yml': undefined, 'transform/orders.sql': undefined, 'more/orders.sql': 'x' })).toEqual(['DBT002 transform/orders.yml']);
  });
  it('DBT019 a change in dbt_project.yml that can reach every model', async () => {
    const project = (more: string): Files => ({ 'dbt_project.yml': `name: p\nversion: "1"\n${more}` });
    const r = new Repo();
    for (const [p, c] of Object.entries({ ...base, ...project('models:\n  p:\n    +schema: analytics\n    +contract:\n      enforced: true\n') })) r.write(p, c);
    r.commit();
    r.write('dbt_project.yml', 'name: p\nversion: "1"\nmodels:\n  p:\n    +schema: scratch\n    +enabled: false\n').commit();
    const got = await check(r.dir, '--base', 'HEAD~1');
    expect(got.rules).toEqual(['DBT019 dbt_project.yml']);
    expect(got.code).toBe(2);
    for (const key of ['models.p.+schema', 'models.p.+enabled', 'models.p.+contract']) expect(got.changes[0]?.message).toContain(key);
    for (const [a, b] of [['vars:\n  x: 1\n', 'vars:\n  x: 2\n'], ['', 'model-paths: [models, more]\n']]) expect(await run({ ...base, ...project(a as string) }, project(b as string))).toEqual(['DBT019 dbt_project.yml']);
    expect(await run(base, { 'dbt_project.yml': 'name: q\n' })).toEqual(['DBT019 dbt_project.yml']);
    expect(await run({ ...base, ...project('') }, { 'dbt_project.yml': 'name: p\nversion: "2"\nclean-targets: [target]\n' })).toEqual([]);
    expect(await run(base, { 'dbt_project.yml': 'name: [' })).toEqual(['DBT902 dbt_project.yml']);
  });
  it('DBT019 only for a project that has something to do with the current folder', async () => {
    const r = new Repo();
    r.write('a/dbt_project.yml', 'name: a').write('b/dbt_project.yml', 'name: b').write('a/models/x.yml', yml('x')).commit();
    r.write('a/dbt_project.yml', 'name: a2').write('b/dbt_project.yml', 'name: b2').commit();
    expect((await check(join(r.dir, 'a/models'), '--base', 'HEAD~1')).rules).toEqual(['DBT019 a/dbt_project.yml']);
  });
  it('DBT020 a private model that moves to another group', async () => {
    const m = (access: string, group: string): string => yml('orders', `${access ? `    access: ${access}\n` : ''}    group: ${group}\n`);
    const c = (access: string, group: string): string => yml('orders', `    config:\n      access: ${access}\n      group: ${group}\n`);
    const go = (a: string, b: string): Promise<string[]> => run({ ...base, 'models/orders.yml': a }, { 'models/orders.yml': b });
    expect(await go(m('private', 'x'), m('private', 'y'))).toEqual(['DBT020 models/orders.yml']);
    expect(await go(c('private', 'x'), m('private', 'y'))).toEqual(['DBT020 models/orders.yml']);
    expect(await go(m('public', 'x'), m('public', 'y'))).toEqual(['DBT017 models/orders.yml']);
    expect(await go(m('private', 'x'), m('protected', 'y'))).toEqual(['DBT017 models/orders.yml', 'DBT017 models/orders.yml']);
  });
});

describe('a clone without all its objects', () => {
  const blobless = (): { c: string; packs: () => string } => {
    const r = new Repo();
    r.write('a.schema.json', { type: 'string' }).commit();
    r.write('a.schema.json', { type: 'null' }).commit();
    r.git('config', 'uploadpack.allowFilter', 'true');
    const c = join(new Repo().dir, 'c');
    execFileSync('git', ['clone', '-q', '--no-checkout', '--filter=blob:none', pathToFileURL(r.dir).href, c], { stdio: 'ignore' });
    return { c, packs: () => readdirSync(join(c, '.git/objects'), { recursive: true }).map(String).sort().join('\n') };
  };
  it('is refused, and nothing is fetched', async () => {
    const { c, packs } = blobless();
    const before = packs();
    const got = await cli(c, 'check', '--base', 'HEAD~1', '--head', 'HEAD');
    expect([got.code, got.out]).toEqual([3, '']);
    expect(got.err).toContain('partial clone');
    expect(packs()).toBe(before);
  });
  // Newer git reports a missing object where older git stops. Without the promisor settings every version reports it.
  it('is refused also when git itself does not stop', async () => {
    const { c } = blobless();
    for (const key of ['remote.origin.promisor', 'remote.origin.partialclonefilter', 'extensions.partialclone']) {
      try {
        execFileSync('git', ['config', '--unset', key], { cwd: c, stdio: 'ignore' });
      } catch {
        // Not every version writes every key.
      }
    }
    const got = await cli(c, 'check', '--base', 'HEAD~1', '--head', 'HEAD');
    expect([got.code, got.out]).toEqual([3, '']);
  });
});

describe('no false alarms', () => {
  const diff = (a: unknown, b: unknown): string[] => diffJsonSchema(a, b).map((c) => `${c.rule} ${c.class} ${c.pointer}`);
  it('JS018 a pattern added to a closed schema only allows more, unless something could already match it', () => {
    const closed = (names: string[], patterns: S = {}): S => ({ properties: Object.fromEntries(names.map((n) => [n, {}])), patternProperties: patterns, additionalProperties: false });
    const x = { type: 'string' };
    expect(diff(closed(['a']), closed(['a'], { '^x-': x }))).toEqual(['JS018 warning /patternProperties/^x-']);
    expect(diff(closed(['x-a']), closed(['x-a'], { '^x-': x }))).toEqual(['JS018 breaking /patternProperties/^x-']);
    expect(diff(closed([], { '^y-': x }), closed([], { '^y-': x, '^x-': x }))).toEqual(['JS018 warning /patternProperties/^x-']);
    for (const p of ['^[a-z]', '-', '^x', '^x-a', '^x?', '^(y)', '^a|x']) expect(diff(closed([], { [p]: x }), closed([], { [p]: x, '^x-': x }))).toEqual(['JS018 breaking /patternProperties/^x-']);
    expect(diff({}, { patternProperties: { '^x-': x } })).toEqual(['JS018 breaking /patternProperties/^x-']);
  });
  it('reordered branches are no change', () => {
    const [p, q, r] = [{ type: 'string' }, { type: 'integer' }, { maxLength: 1 }];
    for (const k of ['anyOf', 'allOf', 'oneOf']) expect(diff({ [k]: [p, q, r] }, { [k]: [r, p, q] })).toEqual([]);
    expect(diff({ anyOf: [p, q] }, { anyOf: [r, q, p] })).toEqual(['JS019 warning /anyOf']);
    // In oneOf the number of equal branches matters.
    expect(diff({ oneOf: [p, p, q] }, { oneOf: [p, q, q] })).toEqual(['JS900 unknown /oneOf']);
  });
  it('a one-value enum is a const', () => {
    expect(diff({ enum: ['a'] }, { const: 'a' })).toEqual([]);
    expect(diff({ const: { a: 1, b: 2 } }, { enum: [{ b: 2, a: 1 }] })).toEqual([]);
    expect(diff({ oneOf: [{ const: 1 }, { const: 2 }] }, { oneOf: [{ enum: [1] }, { enum: [2] }] })).toEqual([]);
    expect(diff({ const: 'a' }, { enum: ['b'] }).map((x) => x.split(' ')[0])).toContain('JS007');
    expect(diff({ const: 'a' }, { enum: ['a'], const: 'b' }).map((x) => x.split(' ')[0])).toContain('JS007');
  });
});

describe('symbolic links are followed inside the repository', () => {
  const s = (type: string, more: S = {}): S => ({ type: 'object', properties: { a: { type } }, ...more });
  type Links = Record<string, string>;
  /** Commits files and links, changes them, commits again and checks from `sub`. */
  async function go(old: [Files, Links], now: [Files, Links], sub = '.'): Promise<Awaited<ReturnType<typeof check>>> {
    const r = new Repo();
    for (const [files, links] of [old, now]) {
      for (const [f, c] of Object.entries(files)) {
        if (c === undefined) r.git('rm', '-q', f);
        else r.write(f, c);
      }
      for (const [f, to] of Object.entries(links)) {
        mkdirSync(dirname(join(r.dir, f)), { recursive: true });
        if (lstatSync(join(r.dir, f), { throwIfNoEntry: false })) unlinkSync(join(r.dir, f));
        symlinkSync(to, join(r.dir, f));
      }
      r.commit();
    }
    return check(join(r.dir, sub), '--base', 'HEAD~1', '--head', 'HEAD');
  }
  const breaks = ['JS005 api.schema.json'];

  it('a schema link that points elsewhere now, or whose target changed', async () => {
    const two = { 'v1.json': s('number'), 'v2.json': s('integer') };
    expect((await go([two, { 'api.schema.json': 'v1.json' }], [{}, { 'api.schema.json': 'v2.json' }])).rules).toEqual(breaks);
    expect((await go([{ 'v1.txt': s('number') }, { 'api.schema.json': 'v1.txt' }], [{ 'v1.txt': s('integer') }, {}])).rules).toEqual(breaks);
    const got = await go([{ 'v1.txt': s('number') }, { 'api.schema.json': 'v1.txt' }], [{ 'b.txt': 'b' }, {}]);
    expect([got.rules, got.checked, got.found]).toEqual([[], 1, 1]);
  });
  it('a file that becomes a link to the same content is no change', async () => {
    expect((await go([{ 'api.schema.json': s('number') }, {}], [{ 'v1.txt': s('number') }, { 'api.schema.json': 'v1.txt' }])).rules).toEqual([]);
    expect((await go([{ 'api.schema.json': s('number') }, {}], [{ 'v1.txt': s('integer') }, { 'api.schema.json': 'v1.txt' }])).rules).toEqual(breaks);
  });
  it('a $ref in a linked schema is looked up next to the link and next to the file', async () => {
    const a = { properties: { a: { $ref: 'defs.txt' } } };
    expect((await go([{ 'x/v1.txt': a, 'x/defs.txt': { type: 'number' } }, { 'api.schema.json': 'x/v1.txt' }], [{ 'x/defs.txt': { type: 'integer' } }, {}])).rules).toEqual(breaks);
    expect((await go([{ 'x/v1.txt': a, 'defs.txt': { type: 'number' } }, { 'api.schema.json': 'x/v1.txt' }], [{ 'defs.txt': { type: 'integer' } }, {}])).rules).toEqual(breaks);
  });
  it('a link to a folder', async () => {
    const two = { 'v1/a.schema.json': s('number'), 'v2/a.schema.json': s('integer') };
    expect((await go([two, { cur: 'v1' }], [{}, { cur: 'v2/' }])).rules).toEqual(['JS005 cur/a.schema.json']);
    // The same link to a changed file: reported once, where the file is.
    expect((await go([two, { cur: 'v1' }], [{ 'v1/a.schema.json': s('integer') }, {}])).rules).toEqual(['JS005 v1/a.schema.json']);
    expect((await go([{ ...two, 'in/x.txt': 'x' }, { 'in/cur': '../v1' }], [{ 'v1/a.schema.json': s('integer') }, {}], 'in')).rules).toEqual(['JS005 in/cur/a.schema.json']);
    // Links in a circle end.
    expect((await go([two, { 'v1/up': '..', 'v1/b': '../v2', 'v2/b': '../v1', loop: 'loop' }], [{ 'v1/a.schema.json': s('integer') }, {}])).rules).toEqual(['JS005 v1/a.schema.json']);
  });
  it('is unknown when the link changed and cannot be followed', async () => {
    for (const [a, b] of [['/x/1', '/x/2'], ['../../1', '../../2'], ['none1', 'none2']] as const) {
      expect((await go([{}, { 'api.schema.json': a }], [{}, { 'api.schema.json': b }])).rules).toEqual(['JS902 api.schema.json']);
      const dbt = { 'dbt_project.yml': 'name: p\n' };
      expect((await go([dbt, { 'models/o.yml': a }], [{}, { 'models/o.yml': b }])).rules).toEqual(['DBT902 models/o.yml']);
      expect((await go([{}, { 'dbt_project.yml': a }], [{}, { 'dbt_project.yml': b }])).rules).toEqual(['DBT902 dbt_project.yml']);
    }
    expect((await go([{ 'v1.txt': s('number') }, { 'api.schema.json': 'v1.txt' }], [{}, { 'api.schema.json': '/x' }])).rules).toEqual(['JS902 api.schema.json']);
    const same = await go([{}, { 'api.schema.json': '/x' }], [{ 'b.txt': 'b' }, {}]);
    expect([same.rules, same.checked, same.found]).toEqual([[], 0, 1]);
  });
  it('in the working tree', async () => {
    const r = new Repo();
    r.write('v1/a.txt', s('number')).write('v2/a.txt', s('integer')).write('b.schema.json', { $ref: 'v1/a.txt' });
    symlinkSync('v1/a.txt', join(r.dir, 'api.schema.json'));
    symlinkSync('v1', join(r.dir, 'cur'));
    r.commit();
    r.write('v1/a.txt', s('integer'));
    expect((await check(r.dir, '--base', 'HEAD')).rules).toEqual(['JS005 api.schema.json', 'JS005 b.schema.json']);
    r.write('v1/a.txt', s('number'));
    expect((await check(r.dir, '--base', 'HEAD')).rules).toEqual([]);
    unlinkSync(join(r.dir, 'cur'));
    r.write('cur/a.txt', 'a');
    expect((await check(r.dir, '--base', 'HEAD')).rules).toEqual([]);
    unlinkSync(join(r.dir, 'api.schema.json'));
    symlinkSync('v2/a.txt', join(r.dir, 'api.schema.json'));
    expect((await check(r.dir, '--base', 'HEAD')).rules).toEqual(['JS005 api.schema.json']);
  });
  it('dbt files', async () => {
    const yml = (type: string): string => `models:\n  - name: o\n    config: {contract: {enforced: true}}\n    columns:\n      - {name: id, data_type: ${type}}\n`;
    const p = { 'dbt_project.yml': 'name: p\n', 'models/o.sql': 'x' };
    expect((await go([{ ...p, 'models/v1.yml': yml('int') }, { 'models/o.yml': 'v1.yml' }], [{ 'models/v1.yml': undefined, 'meta/v2.txt': yml('text') }, { 'models/o.yml': '../meta/v2.txt' }])).rules).toEqual(['DBT005 models/o.yml']);
    expect((await go([{ ...p, 'meta/o.yml': yml('int') }, { 'models/o.yml': '../meta/o.yml' }], [{ 'meta/o.yml': yml('text') }, {}])).rules).toEqual(['DBT005 models/o.yml']);
    const shared = { 'p/dbt_project.yml': 'name: p\n', 'shared/o.sql': 'x', 'shared/o.yml': yml('int') };
    expect((await go([shared, { 'p/models': '../shared' }], [{ 'shared/o.yml': yml('text') }, {}])).rules).toEqual(['DBT005 p/models/o.yml']);
    expect((await go([shared, { 'p/models': '../shared' }], [{ 'shared/o.sql': undefined }, {}])).rules).toEqual(['DBT001 p/models/o.yml']);
  });
});

it('a $ref that matches a file only when case is ignored', async () => {
  const a = { 'a.schema.json': { $ref: 'Lib/Defs.json#/d' }, 'lib/defs.json': { d: { type: 'number' } } };
  expect(await run(a, { 'lib/defs.json': { d: { type: 'integer' } } })).toEqual(['JS901 a.schema.json']);
  expect(await run(a, { 'b.txt': 'b' })).toEqual([]);
});

it('a file without an extension is found by its $id', async () => {
  const d = (type: string): S => ({ $id: 'https://ex.com/defs', definitions: { m: { type } } });
  expect(await run({ 'a.schema.json': { $ref: 'https://ex.com/defs#/definitions/m' }, 'shared/defs': d('number') }, { 'shared/defs': d('integer') })).toEqual(['JS005 a.schema.json']);
});

it('group changed on a model whose access is not stated in its YAML', () => {
  const m = (access: string, group: string): Record<string, string> => ({ 'dbt_project.yml': 'name: p', 'models/m.yml': `models:\n  - name: m\n    group: ${group}\n${access && `    access: ${access}\n`}` });
  const go = (a: string, b: string): string[] => diffDbt(m(a, 'x'), m(b, 'y')).filter((c) => c.pointer.endsWith('group')).map((c) => c.rule);
  expect([go('', ''), go('private', ''), go('protected', ''), go('public', '')]).toEqual([['DBT901'], ['DBT901'], ['DBT901'], ['DBT901']]);
  expect([go('protected', 'protected'), go('public', 'public'), go('', 'public')]).toEqual([['DBT017'], ['DBT017'], ['DBT017']]);
  expect(diffDbt(m('', 'x'), m('', 'y'))[0]?.message).toContain('dbt_project.yml or in SQL');
});

it('says so when only dbt_project.yml was found', async () => {
  const r = new Repo();
  r.write('dbt_project.yml', 'name: p\n').commit();
  r.write('a.txt', 'a').commit();
  expect((await cli(r.dir, 'check', '--base', 'HEAD~1')).out).toContain('No JSON Schema or dbt model files were found, only dbt_project.yml.');
});

describe('drafts 3 and 4, where `id` names a schema', () => {
  const D4 = 'http://json-schema.org/draft-04/schema#';
  const viaId = (head: S, base: S, ref = '#base', id = '#base'): S => ({ ...head, allOf: [{ $ref: ref }, { properties: { n: { type: 'integer' } } }], definitions: { base: { id, properties: base } } });
  const classes = (a: S, b: S): string[] => diffJsonSchema(a, b).map((c) => `${c.rule} ${c.class}`);
  const added = { k: {}, n: { minimum: 0 } };

  it.each([
    ['draft 4', { $schema: D4 }],
    ['draft 3', { $schema: 'http://json-schema.org/draft-03/schema#' }],
    ['no $schema', {}],
    ['a $schema of another party', { $schema: 'https://example.com/dialect' }],
  ])('a definition used by its `id` is never safe to change: %s', (_, head) => {
    expect(new Set(classes(viaId(head, { k: {} }), viaId(head, added)))).toEqual(new Set(['JS900 unknown']));
    expect(new Set(classes(viaId(head, { k: {} }, 'item.json', 'item.json'), viaId(head, added, 'item.json', 'item.json')))).toEqual(new Set(['JS900 unknown']));
  });

  it('says what breaks, and nothing else than unknown', () => {
    const s = (x: S): S => ({ $schema: D4, type: 'object', ...x });
    expect(classes(s({ properties: { a: { type: 'number' } } }), s({ properties: { a: { type: 'integer' } } }))).toEqual(['JS005 breaking']);
    expect(classes(s({ required: ['a'] }), s({}))).toEqual(['JS900 unknown']);
    expect(classes(s({ properties: { a: { const: 1 } } }), s({ properties: { a: { enum: [1] } } }))).toEqual(['JS900 unknown']);
    expect(classes(s({ id: 'a.json' }), s({ id: 'b.json' }))).toEqual(['JS900 unknown']);
    expect(classes(s({}), s({}))).toEqual([]);
  });

  it('holds when only one side, or only a schema inside, is that old', () => {
    const D7 = 'http://json-schema.org/draft-07/schema#';
    expect(classes({ $schema: D4, required: ['a'] }, { $schema: D7 })).not.toContain('JS004 safe');
    expect(classes({ $schema: D7, required: ['a'], definitions: { o: { $schema: D4 } } }, { $schema: D7, definitions: { o: { $schema: D4 } } }).every((c) => !c.endsWith('safe') && !c.endsWith('warning'))).toBe(true);
  });

  it('a later draft keeps its answers, also with a property named id', () => {
    for (const $schema of ['http://json-schema.org/draft-06/schema#', 'http://json-schema.org/draft-07/schema#', 'https://json-schema.org/draft/2019-09/schema', 'https://json-schema.org/draft/2020-12/schema']) {
      const s = (x: S): S => ({ $schema, type: 'object', properties: { id: { type: 'string' } }, ...x });
      expect(classes(s({ required: ['id'] }), s({}))).toEqual(classes({ type: 'object', required: ['id'] }, { type: 'object' }));
      expect(classes(s({ required: ['id'] }), s({}))[0]).not.toContain('unknown');
    }
  });
});
