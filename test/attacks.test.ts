import { Ajv } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { diffDbt, diffJsonSchema, summarize } from '../src/index.js';

/**
 * Changes that look harmless and take something away. They were written by another model that read docs/RULES.md and was
 * asked to fool the tool. `unknown` is a good answer here. `safe` never is.
 */
type Case<T> = { id: string; idea: string; old: T; new: T };
type Schema = { $schema?: string };
const cases = JSON.parse(readFileSync(new URL('./corpus/attacks.json', import.meta.url), 'utf8')) as { jsonSchema: (Case<Schema> & { instance: unknown })[]; dbt: Case<string>[] };

const options = { strict: false, allErrors: true, logger: false, validateFormats: false } as const;
const accepts = (schema: Schema, data: unknown): boolean => {
  const draft = schema.$schema ?? '';
  const ajv = draft.includes('2019') ? new Ajv2019(options) : draft.includes('2020') ? new Ajv2020(options) : new Ajv(options);
  return ajv.validate(schema, data) as boolean;
};

it.each(cases.jsonSchema)('JSON Schema $id: $idea', (c) => {
  expect([accepts(c.old, c.instance), accepts(c.new, c.instance)]).toEqual([true, false]);
  expect(['breaking', 'unknown']).toContain(summarize(diffJsonSchema(c.old, c.new, { file: 'a.schema.json' })).class);
});

it.each(cases.dbt)('dbt $id: $idea', (c) => {
  const project = { 'dbt_project.yml': 'name: p\nversion: "1"\n' };
  expect(summarize(diffDbt({ ...project, 'm.yml': c.old }, { ...project, 'm.yml': c.new })).class).not.toBe('safe');
});

it.each([['text', 'a', 'b'], ['a list', ['a'], ['b']], ['nothing', undefined, {}]])('diffDbt refuses %s, because no finding would read as safe', (_, a, b) => {
  expect(() => diffDbt(a as never, b as never)).toThrow(TypeError);
});
