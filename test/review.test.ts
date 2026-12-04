import { execFileSync } from 'node:child_process';
import { readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffJsonSchema } from '../src/index.js';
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
    expect(await run({ ...base, ...project('') }, { 'dbt_project.yml': 'name: p\nversion: "2"\nprofile: x\nclean-targets: [target]\n' })).toEqual([]);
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
