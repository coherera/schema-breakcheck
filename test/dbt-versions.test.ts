import { stringify } from 'yaml';
import { describe, expect, it } from 'vitest';
import { diffDbt, summarize, type Change } from '../src/index.js';
import { fuzzDbt } from './fuzz/dbt.mjs';
import { check, Repo } from './helpers.js';

/*
 * Where a model says nothing, something else decides: a default of dbt, a version of the model, or dbt_project.yml. To say
 * nothing and to state the default are the same only when none of the others has a say.
 */
type S = Record<string, unknown>;
const ON = { contract: { enforced: true } };
const project = (models?: S): string => stringify({ name: 'p', ...(models ? { models } : {}) });
const files = (model: S, models?: S): Record<string, string> => ({ 'dbt_project.yml': project(models), 'models/s.yml': stringify({ version: 2, models: [{ name: 'dim', ...model }] }), 'models/dim_v1.sql': '', 'models/dim_v2.sql': '', 'models/dim.sql': '' });
const diff = (a: S, b: S, models?: S): Change[] => diffDbt(files(a, models), files(b, models));
const says = (a: S, b: S, models?: S): string => {
  expect([diff(a, a, models), diff(b, b, models)]).toEqual([[], []]);
  return summarize(diff(a, b, models)).class;
};
const both = (a: S, b: S, models?: S): string[] => [says(a, b, models), says(b, a, models)];
const alias = (name: unknown): S => ({ config: { alias: name } });

describe('alias of a model with versions', () => {
  const one = { versions: [{ v: 1 }] };
  const two = { versions: [{ v: 1, config: { alias: 'old' } }, { v: 2 }] };
  it('the name of the model is not what a version is called without an alias', () => {
    for (const m of [one, two]) expect(both(m, { ...m, ...alias('dim') })).toEqual(['breaking', 'breaking']);
    expect(diff(one, { ...one, ...alias('dim') }).map((c) => c.rule)).toEqual(['DBT013']);
    expect(both(one, { ...one, ...alias('other') })).toEqual(['breaking', 'breaking']);
  });
  it('the name that a version has without an alias: macros can change it', () => {
    expect(both(one, { ...one, ...alias('dim_v1') })).toEqual(['unknown', 'unknown']);
    expect(both({ versions: [{ v: 1.5 }] }, { versions: [{ v: 1.5 }], ...alias('dim_v1_5') })).toEqual(['unknown', 'unknown']);
  });
  it('no version uses it', () => {
    const own = { versions: [{ v: 1, config: { alias: 'dim' } }, { v: 2, config: { alias: null } }] };
    expect(both(own, { ...own, ...alias('dim') })).toEqual(['unknown', 'unknown']);
  });
  it('versions that cannot be read', () => {
    for (const versions of ['x', [1], [{}]]) expect(both({ versions }, { versions, ...alias('dim') })).toEqual(['unknown', 'unknown']);
  });
  it('a model without versions keeps its answer', () => {
    for (const m of [{}, { versions: [] }, { versions: null }]) expect(both(m, { ...m, ...alias('dim') })).toEqual(['safe', 'safe']);
  });
  it('in a repository', async () => {
    const go = async (a: S, b: S): Promise<string> => {
      const r = new Repo();
      for (const m of [a, b]) {
        for (const [p, t] of Object.entries(files(m))) r.write(p, t);
        r.commit();
      }
      return (await check(r.dir, '--base', 'HEAD~1')).result;
    };
    expect(await Promise.all([go(one, { ...one, ...alias('dim') }), go({ ...one, ...alias('dim') }, one)])).toEqual(['breaking', 'breaking']);
  });
});

describe('null is not the same as nothing', () => {
  it('alias, schema and others: dbt takes null and not what dbt_project.yml says', () => {
    for (const key of ['alias', 'schema', 'database', 'materialized', 'enabled', 'access', 'group', 'made_up']) {
      for (const models of [undefined, { [`+${key}`]: 'x' }]) expect([key, both({}, { config: { [key]: null } }, models)]).toEqual([key, ['unknown', 'unknown']]);
    }
    expect(both({}, { config: null })).toEqual(['unknown', 'unknown']);
    // The same for what is otherwise as good as nothing.
    for (const m of [{ alias: 'dim' }, { access: 'protected' }]) expect([m, both({ config: m }, { config: { [Object.keys(m)[0] as string]: null } })]).toEqual([m, ['unknown', 'unknown']]);
    expect(both({ config: { enabled: true } }, { config: { enabled: null } })).toEqual(['unknown', 'safe']);
  });
  it('a contract', () => {
    for (const contract of [null, {}, { enforced: null }]) expect(both({}, { config: { contract } }, { '+contract': { enforced: true } })).toEqual(['unknown', 'unknown']);
  });
  it('a setting of a test that dbt_project.yml has too', () => {
    const t = (config: S): S => ({ columns: [{ name: 'id', data_tests: [{ not_null: { config } }] }] });
    const f = (m: S, tests: S): Record<string, string> => ({ ...files(m), 'dbt_project.yml': stringify({ name: 'p', data_tests: tests }) });
    const go = (a: S, b: S, tests: S): string => summarize(diffDbt(f(t(a), tests), f(t(b), tests))).class;
    for (const [a, b] of [[{}, { where: null }], [{ severity: null }, {}]] as [S, S][]) expect([go(a, b, { '+where': 'x', '+severity': 'warn' }), go(a, b, {})]).toEqual(['unknown', 'safe']);
  });
  it('where nothing else can say something', () => {
    for (const key of ['description', 'columns', 'tests', 'meta', 'tags', 'latest_version', 'versions']) expect([key, both({}, { [key]: null })]).toEqual([key, ['safe', 'safe']]);
  });
});

describe('what a version states itself', () => {
  const version = (config: S): S => ({ versions: [{ v: 1, config }, { v: 2 }] });
  it('group: a version can be private although the model is public', () => {
    const m = (group: string, v: S): S => ({ ...version(v), config: { access: 'public', group } });
    expect(says(m('a', {}), m('b', {}))).toBe('safe');
    expect(says(m('a', { access: 'private' }), m('b', { access: 'private' }))).toBe('unknown');
  });
  it('contract: columns that are only documentation for the model are enforced for a version', () => {
    const c = (...columns: S[]): S => ({ columns });
    const [a, b, x] = [{ name: 'a', data_type: 'int' }, { name: 'b', data_type: 'int' }, { name: 'x', data_type: 'int' }];
    const changes: [S, S][] = [[c(a, b), c(a)], [c(a, b), c(b, a)], [c(a, b), c(a, x, b)], [c(a), c({ ...a, data_type: 'text' })], [c({ name: 'a' }), c(a)]];
    for (const top of [{}, { config: { contract: { enforced: false } } }]) for (const v of [ON, { contract: { enforced: '{{ var("x") }}' } }]) for (const [p, q] of changes) {
      expect([p, q, says({ ...version(v), ...top, ...p }, { ...version(v), ...top, ...q })]).toEqual([p, q, 'unknown']);
    }
    expect(says({ ...version(ON), ...c(a) }, { ...version(ON), ...c({ ...a, description: 'x' }) })).toBe('safe');
    expect(says({ ...version({}), ...c(a, b) }, { ...version({}), ...c(a, b, x) })).toBe('safe');
  });
  it('columns: dbt puts those of the model first and those of the version after them, so a new last one of the model moves the others', () => {
    const c = (...names: string[]): S => ({ columns: names.map((name) => ({ name, data_type: 'int' })) });
    for (const columns of [[{ name: 'q', data_type: 'int' }], [{ include: 'all' }, { name: 'q', data_type: 'int' }], [{ include: ['a'] }], 'x']) {
      const versions = [{ v: 1, columns }, { v: 2 }];
      expect([columns, says({ config: ON, versions, ...c('a') }, { config: ON, versions, ...c('a', 'b') })]).toEqual([columns, 'unknown']);
      expect([columns, says({ versions, ...c('a') }, { versions, ...c('a', 'b') }, { '+contract': { enforced: true } })]).toEqual([columns, 'unknown']);
      expect([columns, says({ versions, ...c('a') }, { versions, ...c('a', 'b') })]).toEqual([columns, 'safe']);
    }
    expect(says({ config: ON, ...version({}), ...c('a') }, { config: ON, ...version({}), ...c('a', 'b') })).toBe('safe');
  });
});

it('dbt_project.yml may enforce the contract, and a column is added before one that was there', () => {
  const c = (...names: string[]): S => ({ columns: names.map((name) => ({ name, data_type: 'int' })) });
  expect(says(c('a', 'b'), c('a', 'x', 'b'), { '+contract': { enforced: true } })).toBe('unknown');
  expect(says(c('a', 'b'), c('a', 'b', 'x'), { '+contract': { enforced: true } })).toBe('safe');
  expect(says(c('a', 'b'), c('a', 'x', 'b'))).toBe('safe');
});

describe('random models, with versions and without', () => {
  it.each([1, 2])('nothing is called safe with which readers lose something, seed %i', (seed) => {
    const got = fuzzDbt({ diffDbt, summarize }, { pairs: 5000, seed });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    expect(got.judged).toBeGreaterThan(1500);
    // Versions, and an alias that comes or goes: the kind that no generator made before.
    for (const kind of ['versions, no alias to alias', 'versions, alias to no alias', 'no versions, no alias to alias', 'no versions, alias to no alias']) expect(got.kinds[kind]?.broke).toBeGreaterThan(40);
    expect(Math.min(...Object.values(got.written))).toBeGreaterThan(50);
  });
  it('a tool that takes the name of the model for the name of its versions is caught', () => {
    const careless: typeof diffDbt = (a, b) => diffDbt(a, b).filter((c) => !(c.rule === 'DBT013' && c.message.includes('Each version')));
    expect(fuzzDbt({ diffDbt: careless, summarize }, { pairs: 5000, seed: 1, show: 0 }).wrong).toBeGreaterThan(20);
  });
});
