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
    expect(one(a, col({ data_type: ' INT ' }))).toEqual([]);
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
    expect(one(col({ tests: ['not_null'] }), col({ data_tests: [{ name: 'x', test_name: 'not_null' }] }))).toEqual([]);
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
    // An edited check is not an addition.
    expect(one({ constraints: [{ type: 'check', expression: 'a > 1' }] }, { constraints: [{ type: 'check', expression: 'a > 2' }] })).toEqual([]);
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
});
