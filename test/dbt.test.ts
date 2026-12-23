import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { diffDbt, type Change } from '../src/index.js';

type S = Record<string, unknown>;
const brief = (cs: Change[]): string[] => cs.map((c) => `${c.rule} ${c.pointer}`.trim()).sort();
const yml = (...models: S[]): string => stringify({ version: 2, models });
const files = (text: string, ...code: string[]): Record<string, string> => ({ 'models/s.yml': text, ...Object.fromEntries(code.map((c) => [c, ''])) });
const one = (a: S, b: S): Change[] => diffDbt(files(yml({ name: 'm', ...a }), 'models/m.sql'), files(yml({ name: 'm', ...b }), 'models/m.sql'));
const col = (more: S = {}): S => ({ columns: [{ name: 'id', ...more }] });
const on = { config: { contract: { enforced: true } } };
const values = (...v: unknown[]): S => ({ accepted_values: { values: v } });

describe('dbt rules', () => {
  it('DBT001, DBT002 model removed', () => {
    const old = files(yml({ name: 'm' }), 'models/m.sql');
    expect(brief(diffDbt(old, files(yml())))).toEqual(['DBT001 /models/m']);
    expect(brief(diffDbt(old, {}))).toEqual(['DBT001 /models/m']);
    expect(brief(diffDbt(old, files(yml(), 'models/other/m.sql')))).toEqual(['DBT002 /models/m']);
    expect(brief(diffDbt(old, files(yml(), 'models/m.py')))).toEqual(['DBT002 /models/m']);
    expect(brief(diffDbt(old, files(yml(), 'tests/m.sql')))).toEqual(['DBT001 /models/m']);
  });
  it('a model that moves to another file is not a change', () => {
    expect(diffDbt({ 'models/a.yml': yml({ name: 'm' }) }, { 'models/b.yml': yml({ name: 'm' }) })).toEqual([]);
  });
  it('keeps the same model name in two projects apart', () => {
    const p = (a: string): Record<string, string> => ({ 'x/dbt_project.yml': '', 'y/dbt_project.yml': '', 'x/models/s.yml': a, 'y/models/s.yml': yml({ name: 'm' }), 'y/models/m.sql': '' });
    expect(brief(diffDbt(p(yml({ name: 'm' })), p(yml())))).toEqual(['DBT001 /models/m']);
  });
  it('a project folder that moves is not a change', () => {
    const p = (d: string): Record<string, string> => ({ [`${d}/dbt_project.yml`]: '', [`${d}/models/s.yml`]: yml({ name: 'm' }) });
    expect(diffDbt(p('x'), p('y'))).toEqual([]);
  });
  it('+contract on a model is not a contract: the + prefix is for dbt_project.yml', () => {
    const plus = { config: { '+contract': { enforced: true } } };
    const got = one({ ...col(), ...plus }, plus);
    expect(brief(got)).toEqual(['DBT004 /models/m/columns/id']);
    expect(got[0]?.message).toContain('contract: not stated here');
    expect(brief(one({}, plus))).toEqual(['DBT901 /models/m/config/+contract']);
  });
  it('DBT003, DBT004 column removed', () => {
    expect(brief(one({ ...on, ...col() }, on))).toEqual(['DBT003 /models/m/columns/id']);
    expect(brief(one({ contract: { enforced: true }, ...col() }, { contract: { enforced: true } }))).toEqual(['DBT003 /models/m/columns/id']);
    const loose = one(col(), {});
    expect(brief(loose)).toEqual(['DBT004 /models/m/columns/id']);
    expect(loose[0]?.message).toContain('contract: not stated here');
    expect(brief(one(col(), on))).toEqual(['DBT004 /models/m/columns/id', 'DBT011 /models/m/config/contract']);
  });
  it('DBT005, DBT006 data_type changed', () => {
    const [a, b] = [col({ data_type: 'int' }), col({ data_type: 'text' })];
    expect(brief(one({ ...on, ...a }, { ...on, ...b }))).toEqual(['DBT005 /models/m/columns/id/data_type']);
    const loose = one(a, b);
    expect(brief(loose)).toEqual(['DBT006 /models/m/columns/id/data_type']);
    expect(loose[0]?.message).toContain('contract: not stated here');
    expect(brief(one(a, col({ data_type: 'INT' })))).toEqual(['DBT011 /models/m/columns/id/data_type']);
    for (const [x, y] of [['int', 'integer'], ['BOOL', 'boolean'], ['decimal(10, 2)', 'numeric(10,2)']]) expect(brief(one({ ...on, ...col({ data_type: x }) }, { ...on, ...col({ data_type: y }) }))).toEqual(['DBT011 /models/m/columns/id/data_type']);
    for (const [x, y] of [['int', 'bigint'], ['decimal(10,2)', 'numeric(10,3)'], ['text', 'varchar'], ['array<int>', 'array<integer>']]) expect(brief(one({ ...on, ...col({ data_type: x }) }, { ...on, ...col({ data_type: y }) }))).toEqual(['DBT005 /models/m/columns/id/data_type']);
    expect(brief(one(a, col()))).toEqual(['DBT006 /models/m/columns/id/data_type']);
  });
  it('DBT007 contract turned off', () => {
    expect(brief(one(on, { config: { contract: { enforced: false } } }))).toEqual(['DBT007 /models/m/config/contract']);
    expect(brief(one(on, {}))).toEqual(['DBT007 /models/m/config/contract']);
    expect(one(on, { contract: { enforced: true } })).toEqual([]);
  });
  it('DBT008 not_null or unique removed, in each spelling', () => {
    for (const key of ['tests', 'data_tests']) expect(brief(one(col({ [key]: ['not_null', 'unique'] }), col({ [key]: ['unique'] })))).toEqual(['DBT008 /models/m/columns/id/not_null']);
    expect(brief(one(col({ constraints: [{ type: 'unique' }] }), col()))).toEqual(['DBT008 /models/m/columns/id/unique']);
    expect(brief(one({ constraints: [{ type: 'primary_key', columns: ['a', 'b'] }] }, {}))).toEqual(['DBT008 /models/m/not_null', 'DBT008 /models/m/not_null', 'DBT008 /models/m/unique']);
    expect(one(col({ tests: ['not_null'] }), col({ constraints: [{ type: 'not_null' }] }))).toEqual([]);
    expect(one(col({ tests: ['not_null'] }), col({ data_tests: [{ test_name: 'not_null' }] }))).toEqual([]);
    expect(brief(one(col({ tests: ['not_null'] }), col({ tests: [{ not_null: { config: { where: 'x > 1' } } }] })))).toEqual(['DBT008 /models/m/columns/id/not_null']);
    expect(brief(one(col({ tests: ['not_null'] }), col({ tests: [{ not_null: { config: { enabled: false } } }] })))).toEqual(['DBT008 /models/m/columns/id/not_null']);
  });
  it('DBT009, DBT010 accepted_values', () => {
    const at = '/models/m/columns/id/accepted_values';
    expect(brief(one(col({ tests: [values('a')] }), col({ tests: [values('a', 'b')] })))).toEqual([`DBT009 ${at}`]);
    expect(brief(one(col({ tests: [values('a')] }), col()))).toEqual([`DBT009 ${at}`]);
    expect(brief(one(col({ tests: [values('a', 'b')] }), col({ tests: [values('a')] })))).toEqual([`DBT010 ${at}`]);
    expect(brief(one(col({ tests: [values('a')] }), col({ tests: [values('b')] })))).toEqual([`DBT009 ${at}`, `DBT010 ${at}`]);
    expect(one(col({ tests: [values('a', 1)] }), col({ data_tests: [{ accepted_values: { arguments: { values: ['1', 'a'] } } }] }))).toEqual([]);
  });
  it('does not read y, yes and on as booleans', () => {
    const t = (v: string): Record<string, string> => ({ 'm.yml': `models:\n  - name: m\n    columns:\n      - name: y\n        tests:\n          - accepted_values:\n              values: [${v}]\n` });
    expect(brief(diffDbt(t('y, n'), t('yes, n')))).toEqual(['DBT009 /models/m/columns/y/accepted_values', 'DBT010 /models/m/columns/y/accepted_values']);
  });
  it('DBT011 additions and descriptions', () => {
    expect(brief(diffDbt({}, files(yml({ name: 'm' }))))).toEqual(['DBT011 /models/m']);
    expect(brief(one({}, col({ tests: ['not_null'] })))).toEqual(['DBT011 /models/m/columns/id']);
    expect(brief(one({}, on))).toEqual(['DBT011 /models/m/config/contract']);
    expect(brief(one({ description: 'a', meta: { x: 1 }, tags: ['a'] }, { description: 'b', config: { meta: { x: 2 }, tags: ['b'] } }))).toEqual(['DBT011 /models/m/description', 'DBT011 /models/m/meta', 'DBT011 /models/m/tags']);
  });
  it('DBT012 a check added', () => {
    expect(brief(one(col(), col({ tests: ['unique'] })))).toEqual(['DBT012 /models/m/columns/id/unique']);
    expect(brief(one({}, { constraints: [{ type: 'check', expression: 'a > 1' }] }))).toEqual(['DBT012 /models/m/check']);
  });
  it('DBT900 versions changed', () => {
    expect(brief(one({ versions: [{ v: 1 }] }, { versions: [{ v: 1 }, { v: 2 }] }))).toEqual(['DBT900 /models/m/versions']);
    expect(one({ versions: [{ v: 1 }] }, { versions: [{ v: 1 }] })).toEqual([]);
  });
  it('DBT902 unreadable YAML', () => {
    const bad = 'models: [';
    expect(brief(diffDbt(files(yml({ name: 'm' })), files(bad)))).toEqual(['DBT902']);
    expect(brief(diffDbt(files('models:\n  a: 1\n'), files(yml({ name: 'm' }))))).toContain('DBT902');
    expect(diffDbt(files(bad), files(bad))).toEqual([]);
    expect(brief(diffDbt(files(yml({ name: 'm' }, { name: 'm', description: 'x' })), files(yml({ name: 'm' }))))).toEqual(['DBT902 /models/m']);
  });

  /** The same setting at the top level and under config. */
  const both = (key: string, from: unknown, to: unknown): string[][] =>
    [(v: unknown): S => (v === undefined ? {} : { [key]: v }), (v: unknown): S => (v === undefined ? {} : { config: { [key]: v } })].map((f) => one(f(from), f(to)).map((c) => c.rule));
  const twice = (...rules: string[]): string[][] => [rules, rules];

  it('DBT013 alias, schema or database', () => {
    for (const key of ['alias', 'schema', 'database']) {
      expect(both(key, 'a', 'b')).toEqual(twice('DBT013'));
      expect(both(key, undefined, 'b')).toEqual(twice('DBT013'));
      expect(both(key, 'a', undefined)).toEqual(twice('DBT013'));
    }
    expect(both('alias', undefined, 'm')).toEqual(twice());
    expect(one({ config: { schema: 'a' } }, { config: { dataset: 'a' } })).toEqual([]);
  });
  it('DBT014 disabled, DBT017 enabled', () => {
    expect(both('enabled', undefined, false)).toEqual(twice('DBT014'));
    expect(both('enabled', true, false)).toEqual(twice('DBT014'));
    expect(both('enabled', false, true)).toEqual(twice('DBT017'));
    expect(both('enabled', false, undefined)).toEqual(twice('DBT017'));
    expect(both('enabled', undefined, true)).toEqual(twice());
    expect(both('enabled', true, "{{ target.name == 'x' }}")).toEqual(twice('DBT901'));
    expect(both('enabled', "{{ target.name == 'x' }}", false)).toEqual(twice('DBT014'));
  });
  it('DBT015 access narrowed, DBT017 access widened', () => {
    for (const [a, b] of [['public', 'protected'], ['public', 'private'], ['protected', 'private'], ['public', undefined], [undefined, 'private']]) {
      expect(both('access', a, b)).toEqual(twice('DBT015'));
      expect(both('access', b, a)).toEqual(twice('DBT017'));
    }
    expect(both('access', undefined, 'protected')).toEqual(twice());
    expect(both('access', 'public', 'other')).toEqual(twice('DBT901'));
  });
  it('DBT016 another check removed or weakened', () => {
    const rel = (more: S = {}): S => ({ relationships: { to: "ref('x')", field: 'id', ...more } });
    for (const key of ['tests', 'data_tests']) {
      const r = (...t: unknown[]): S => col({ [key]: t });
      expect(brief(one(r(rel()), r()))).toEqual(['DBT016 /models/m/columns/id/relationships']);
      expect(brief(one(r(rel()), r(rel({ field: 'other' }))))).toEqual(['DBT016 /models/m/columns/id/relationships']);
      expect(brief(one(r(rel()), r(rel({ severity: 'warn' }))))).toEqual(['DBT016 /models/m/columns/id/relationships']);
      expect(brief(one(r(rel()), r(rel({ config: { where: 'a' } }))))).toEqual(['DBT016 /models/m/columns/id/relationships']);
      expect(brief(one(r(rel()), r(rel({ config: { enabled: false } }))))).toEqual(['DBT016 /models/m/columns/id/relationships']);
      expect(brief(one(r(rel({ severity: 'warn' })), r(rel())))).toEqual(['DBT012 /models/m/columns/id/relationships']);
      expect(brief(one(r('my_test'), r()))).toEqual(['DBT016 /models/m/columns/id/my_test']);
      expect(brief(one({ [key]: ['pkg.my_test'] }, {}))).toEqual(['DBT016 /models/m/pkg.my_test']);
    }
    // Spellings of one test.
    const spelled = [rel(), { relationships: { arguments: { to: "ref('x')", field: 'id' } } }, { test_name: 'relationships', to: "ref('x')", field: 'id' }];
    for (const a of spelled) for (const b of spelled) expect(one(col({ tests: [a] }), col({ data_tests: [b] }))).toEqual([]);
    const c = (expression: string): S => ({ constraints: [{ type: 'check', expression }] });
    expect(brief(one(c('a > 1'), {}))).toEqual(['DBT016 /models/m/check']);
    expect(brief(one(c('a > 1'), c('a > 2')))).toEqual(['DBT016 /models/m/check']);
    expect(brief(one({ ...col(c('a > 1')) }, col()))).toEqual(['DBT016 /models/m/columns/id/check']);
  });
  it('DBT017 settings that readers do not notice', () => {
    for (const key of ['materialized', 'docs', 'persist_docs', 'indexes', 'cluster_by', 'partition_by', 'pre-hook', 'post_hook']) expect(both(key, 'a', 'b')).toEqual(twice('DBT017'));
  });
  it('DBT018 a model that is no longer built', () => {
    expect(both('materialized', 'table', 'ephemeral')).toEqual(twice('DBT018'));
    expect(both('materialized', undefined, 'ephemeral')).toEqual(twice('DBT018'));
    expect(both('materialized', 'ephemeral', 'view')).toEqual(twice('DBT017'));
    expect(both('materialized', undefined, 'table')).toEqual(twice('DBT017'));
    // Something the tool does not read decides now, and it can say ephemeral.
    expect(both('materialized', 'table', undefined)).toEqual(twice('DBT901'));
    expect(both('materialized', 'table', '{{ var("m") }}')).toEqual(twice('DBT901'));
  });
  it('DBT901 any other key on a model or a column', () => {
    for (const key of ['deprecation_date', 'unique_key', 'on_schema_change', 'made_up', 'latest_version']) {
      expect(both(key, 'a', 'b')).toEqual(twice('DBT901'));
      expect(both(key, undefined, 'b')).toEqual(twice('DBT901'));
      expect(both(key, 'a', undefined)).toEqual(twice('DBT901'));
    }
    for (const key of ['quote', 'policy_tags', 'made_up', 'alias', 'enabled', 'contract', 'columns', 'versions']) {
      expect(brief(one(col(), col({ [key]: 'x' })))).toEqual([`DBT901 /models/m/columns/id/${key}`]);
      expect(brief(one(col({ config: { [key]: 'x' } }), col()))).toEqual([`DBT901 /models/m/columns/id/config/${key}`]);
    }
    const rules = (a: S, b: S): string[] => one(a, b).map((c) => c.rule);
    expect(rules({}, { config: { contract: { enforced: false } } })).toEqual(['DBT901']);
    expect(rules(on, { config: { contract: { enforced: true, alias_types: false } } })).toEqual(['DBT901']);
    expect(rules({ columns: { a: 1 } }, { columns: { a: 2 } })).toEqual(['DBT901']);
    expect(rules({ config: 'a' }, { config: 'b' })).toEqual(['DBT901']);
    expect(rules(col({ tests: 'unique' }), col())).toEqual(['DBT901']);
    expect(rules(col({ tests: ['unique'] }), col({ tests: [{ unique: { name: 'x' } }] }))).toEqual(['DBT901']);
    expect(rules(col({ tests: ['unique'] }), col({ tests: [{ unique: { config: { store_failures: true } } }] }))).toEqual(['DBT901']);
    expect(rules(col(), col({ tests: [{ unique: { config: { enabled: false } } }] }))).toEqual(['DBT901']);
    expect(rules(col({ tests: ['unique'] }), col({ tests: [{ unique: { description: 'x' } }] }))).toEqual(['DBT011']);
  });
  it('a setting that moves between the top level and config is not a change', () => {
    const s = { alias: 'a', enabled: false, access: 'public', docs: { show: false }, made_up: 1, meta: { a: 1 }, tags: ['t'], contract: { enforced: true } };
    expect(one(s, { config: s })).toEqual([]);
  });
});
