import { expect, it } from 'vitest';
import { diffDbt, diffJsonSchema, summarize } from '../src/index.js';

type S = Record<string, unknown>;
const verdict = (a: S, b: S): string => summarize(diffJsonSchema(a, b)).class;
const str = { type: 'string' };
const D7 = { $schema: 'http://json-schema.org/draft-07/schema#' };

it.each<[string, S, S]>([
  ['another allOf branch', { allOf: [{ required: ['c'] }, { properties: {} }] }, { allOf: [{ required: ['c'] }, { properties: { c: str } }] }],
  ['the parent of an allOf branch', { required: ['c'], allOf: [{ properties: {} }] }, { required: ['c'], allOf: [{ properties: { c: str } }] }],
  ['an anyOf branch', { anyOf: [{ required: ['c'] }, { required: ['d'] }] }, { anyOf: [{ required: ['c'] }, { required: ['d'] }], properties: { c: str } }],
  ['then', { if: { required: ['a'] }, then: { required: ['c'] } }, { if: { required: ['a'] }, then: { required: ['c'] }, properties: { c: str } }],
  ['dependentRequired', { dependentRequired: { a: ['c'] } }, { dependentRequired: { a: ['c'] }, properties: { c: str } }],
  ['dependencies', { ...D7, dependencies: { a: ['c'] } }, { ...D7, dependencies: { a: ['c'] }, properties: { c: str } }],
  ['dependentSchemas, which it triggers', { dependentSchemas: { c: { required: ['a'] } } }, { dependentSchemas: { c: { required: ['a'] } }, properties: { c: str } }],
  [
    'keywords next to a $ref',
    { $ref: '#/$defs/t', properties: { q: str }, required: ['c'], $defs: { t: { properties: { p: str } } } },
    { $ref: '#/$defs/t', properties: { q: str }, required: ['c'], $defs: { t: { properties: { p: str, c: str } } } },
  ],
  [
    'another branch, one level down',
    { allOf: [{ properties: { m: { required: ['c'] } } }, { properties: { m: { type: 'object' } } }] },
    { allOf: [{ properties: { m: { required: ['c'] } } }, { properties: { m: { type: 'object', properties: { c: str } } } }] },
  ],
])('an added property whose name was already expected by %s is unknown', (_, a, b) => expect(verdict(a, b)).toBe('unknown'));

it('an added property that nothing else mentions stays safe', () => {
  expect(verdict({ allOf: [{ required: ['c'] }, { properties: {} }] }, { allOf: [{ required: ['c'] }, { properties: { n: str } }] })).toBe('safe');
  // dependentRequired counts whatever it names: it treats some names differently from others.
  expect(verdict({ dependentRequired: { a: ['c'] } }, { dependentRequired: { a: ['c'] }, properties: { n: str } })).toBe('unknown');
  // A closed object did not allow the name at all.
  expect(verdict({ dependentRequired: { a: ['c'] }, additionalProperties: false }, { dependentRequired: { a: ['c'] }, additionalProperties: false, properties: { c: str } })).toBe('safe');
});

it('a draft 7 $ref target that now declares what is written next to the $ref is unknown', () => {
  const at = (beside: S, target: S): S => ({ ...D7, properties: { m: { $ref: '#/definitions/t', ...beside } }, definitions: { t: { type: 'object', ...target } } });
  const b = { properties: { b: { type: 'integer' } } };
  expect(verdict(at({ properties: { b: str } }, {}), at({ properties: { b: str } }, b))).toBe('unknown');
  expect(verdict(at({ required: ['b'] }, {}), at({ required: ['b'] }, b))).toBe('unknown');
  expect(verdict(at({ required: ['other'] }, {}), at({ required: ['other'] }, b))).toBe('safe');
});

const yml = 'models:\n  - name: orders\n';
const rules = (a: Record<string, string>, b: Record<string, string>): string[] => diffDbt(a, b).map((c) => `${c.rule} ${c.pointer}`);

it('a dbt model that moves to a folder with other settings is unknown', () => {
  const project = (a: string, b: string): S => ({ 'dbt_project.yml': `name: p\nmodels:\n  p:\n    a:\n      ${a}\n    b:\n      ${b}\n` });
  const at = (folder: string, p: S, yaml = 'models/s.yml'): Record<string, string> => ({ ...p, [`models/${folder}/orders.sql`]: '', [yaml]: yml }) as Record<string, string>;
  const schemas = project('+schema: staging', '+schema: marts');
  expect(rules(at('a', schemas), at('b', schemas))).toEqual(['DBT019 /models/orders']);
  expect(rules(at('a', schemas, 'models/a/s.yml'), at('b', schemas, 'models/b/s.yml'))).toEqual(['DBT019 /models/orders']);
  expect(rules(at('a', schemas), at('a/deeper', schemas))).toEqual([]);
  expect(rules(at('a', project('+materialized: view', '+materialized: ephemeral')), at('b', project('+materialized: view', '+materialized: ephemeral')))).toEqual(['DBT019 /models/orders']);
  for (const p of [project('+schema: same', 'schema: same'), project('+tags: x', '+tags: y'), project('+materialized: view', '+materialized: table')]) expect(rules(at('a', p), at('b', p))).toEqual([]);
});

it.each(['profile: ', 'quoting:\n  identifier: '])('%s changed in dbt_project.yml is unknown', (key) => {
  const at = (v: string): Record<string, string> => ({ 'dbt_project.yml': `name: p\n${key}${v}\n`, 'models/orders.sql': '', 'models/s.yml': yml });
  expect(rules(at('true'), at('false'))).toEqual(['DBT019 ']);
});

it('an added property that only another alternative declares is safe, as RULES.md says under JS002', () => {
  const kind = (k: string, more: S): S => ({ properties: { kind: { const: k }, ...more }, required: ['kind'] });
  expect(verdict({ anyOf: [kind('a', { value: str }), kind('b', {})] }, { anyOf: [kind('a', { value: str }), kind('b', { value: str })] })).toBe('safe');
});
