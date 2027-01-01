import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { change, classFor, RULES } from '../src/types.js';
import { ROOT } from './helpers.js';

const documented = Object.fromEntries([...readFileSync(join(ROOT, 'docs/RULES.md'), 'utf8').matchAll(/^\| ((?:JS|DBT|CM)\d+) \|.*\| (\w+) \|$/gm)].map((m) => [m[1], m[2]]));

const ids = [...readFileSync(join(ROOT, 'docs/RULES.md'), 'utf8').matchAll(/^\| ((?:JS|DBT|CM)\d+) \|/gm)].map((m) => m[1] as string);

it('the rules in the code are the rules in docs/RULES.md, with the same class', () => expect(RULES).toEqual(documented));

it('only JS018 and JS020 take their class from the change', () => expect(ids.filter((id) => !(id in RULES))).toEqual(['JS018', 'JS020']));

it('no rule is safe without a proof', () => {
  for (const id of [...ids, 'JS999']) expect([id, classFor(id, undefined), classFor(id, undefined, 'safe')]).toEqual([id, RULES[id] === 'safe' ? 'unknown' : (RULES[id] ?? 'unknown'), 'unknown']);
  expect(change('JS002', 'a.json', '', '')).toEqual({ rule: 'JS002', class: 'unknown', file: 'a.json', pointer: '', message: '' });
  expect(change('JS002', 'a.json', '', '', 'convention')).toMatchObject({ class: 'safe', proof: 'convention' });
});

it('every rule has a test', () => {
  const tests = ['json-schema', 'dbt', 'cli', 'review', 'content'].map((f) => readFileSync(join(ROOT, `test/${f}.test.ts`), 'utf8')).join('\n');
  expect(ids.filter((id) => !tests.includes(id))).toEqual([]);
});
