import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffDbt, diffJsonSchema, summarize, type Change } from '../src/index.js';
import { ROOT } from './helpers.js';

interface Case {
  id: string;
  kind: 'jsonschema' | 'dbt';
  old: unknown;
  new: unknown;
  oldFiles?: string[];
  newFiles?: string[];
  expect: string;
  rules: string[];
  why: string;
}

const cases = JSON.parse(readFileSync(join(ROOT, 'test/corpus/cases.json'), 'utf8')) as Case[];
const files = (yaml: unknown, code: string[] = []): Record<string, string> => ({ 'models/schema.yml': String(yaml), ...Object.fromEntries(code.map((p) => [p, ''])) });

function run(c: Case): Change[] {
  if (c.kind === 'dbt') return diffDbt(files(c.old, c.oldFiles), files(c.new, c.newFiles));
  return diffJsonSchema(c.old, c.new, { file: 'case.schema.json' });
}

describe('independent corpus', () => {
  it.each(cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const changes = run(c);
    const rules = [...new Set(changes.filter((x) => x.class !== 'safe').map((x) => x.rule))].sort();
    expect({ class: summarize(changes).class, rules }, c.why).toEqual({ class: c.expect, rules: [...new Set(c.rules)].sort() });
  });
});
