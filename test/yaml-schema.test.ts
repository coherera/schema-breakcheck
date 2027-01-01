import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { parseSchema, runDiff } from '../src/check.js';
import { diffJsonSchema, summarize, type Change } from '../src/index.js';
import { Generator, DRAFTS, random } from './fuzz/generate.mjs';
import { check, cli, Repo, ROOT } from './helpers.js';

/** Three ways to write the same data as YAML. */
const FORMS: Record<string, (v: unknown) => string> = {
  block: (v) => stringify(v, { version: '1.1', aliasDuplicateObjects: false, directives: false }),
  quoted: (v) => stringify(v, { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'QUOTE_DOUBLE', aliasDuplicateObjects: false }),
  json: (v) => JSON.stringify(v, null, 2),
};

const answers = (changes: Change[]): [string, string[]] => [summarize(changes).class, changes.map((c) => `${c.class} ${c.rule} ${c.pointer}`).sort()];

interface Pair { id: string; kind?: string; old: unknown; new: unknown }
const read = (name: string): unknown => JSON.parse(readFileSync(join(ROOT, 'test/corpus', name), 'utf8'));
const PAIRS: Pair[] = [...(read('cases.json') as Pair[]).filter((c) => c.kind === 'jsonschema'), ...(read('attacks.json') as { jsonSchema: Pair[] }).jsonSchema];

/** Both revisions written to disk and compared as the command does it. */
function onDisk(repo: Repo, ext: string, old: string, now: string): Change[] {
  repo.write(`old.${ext}`, old).write(`new.${ext}`, now);
  return runDiff(`old.${ext}`, `new.${ext}`, repo.dir).changes;
}

describe.each(Object.entries(FORMS))('the corpus written as YAML (%s)', (_, form) => {
  const repo = new Repo();
  it.each(PAIRS.map((p) => [p.id, p] as const))('%s has the class and rules of its JSON twin', (_id, p) => {
    const json = onDisk(repo, 'schema.json', JSON.stringify(p.old), JSON.stringify(p.new));
    const yaml = onDisk(repo, 'schema.yaml', form(p.old), form(p.new));
    expect(answers(yaml)).toEqual(answers(json));
  });
});

describe('random pairs in both forms', () => {
  it.each([1, 2, 3])('the two forms agree, seed %i', (seed) => {
    let compared = 0;
    let changed = 0;
    for (let n = 0; compared < 1500; n++) {
      const r = random(seed * 100_000 + n);
      const g = new Generator(r, r.pick(Object.keys(DRAFTS)));
      const old: unknown = JSON.parse(JSON.stringify(g.document()));
      for (const version of Array.from({ length: 5 }, () => g.edit(old))) {
        const now: unknown = JSON.parse(JSON.stringify(version.now));
        const form = FORMS[r.pick(Object.keys(FORMS))] as (v: unknown) => string;
        const [a, b] = [parseSchema(form(old), 'a.schema.yaml'), parseSchema(form(now), 'a.schema.yaml')];
        if (!a.ok || !b.ok) throw new Error(`not read: ${form(old)}`);
        expect([a.odd, b.odd]).toEqual([[], []]);
        const json = diffJsonSchema(old, now);
        expect(answers(diffJsonSchema(a.value, b.value))).toEqual(answers(json));
        compared++;
        if (json.length > 0) changed++;
      }
    }
    expect(changed).toBeGreaterThan(500);
  });
});

const S = (body: string): string => `$schema: https://json-schema.org/draft/2020-12/schema\ntype: object\nproperties:\n${body}`;
const A = '  a: {type: string}\n';

// PROVES-RED: with an empty `odd` list in src/yaml-schema.ts these fail, because the tool then finds nothing or says safe.
describe('what JSON cannot hold, or YAML readers take in different ways, is never safe', () => {
  const repo = new Repo();
  const rules = (old: string, now: string): string => [...new Set(onDisk(repo, 'schema.yaml', old, now).map((c) => `${c.class} ${c.rule}`))].sort().join(', ');
  it.each([
    ['a truth value for a text', '  a: {const: "yes"}\n', '  a: {const: yes}\n'],
    ['off', '  a: {enum: ["off"]}\n', '  a: {enum: [off]}\n'],
    ['y as a value', '  a: {const: "y"}\n', '  a: {const: y}\n'],
    ['a date', '  a: {const: "2020-01-01"}\n', '  a: {const: 2020-01-01}\n'],
    ['base 60', '  a: {const: "1:30"}\n', '  a: {const: 1:30}\n'],
    ['a number with _', '  a: {const: "1_000"}\n', '  a: {const: 1_000}\n'],
    ['a leading zero', '  a: {const: 12}\n', '  a: {const: 012}\n'],
    ['an exponent without a point', '  a: {const: 1000}\n', '  a: {const: 1e3}\n'],
    ['a key that is a number', '  "200": {type: string}\n', '  200: {type: string}\n'],
    ['a key that is a truth value', '  "true": {type: string}\n', '  true: {type: string}\n'],
    ['a key y that loses its quotes', '  "y": {type: string}\n', '  y: {type: string}\n'],
    ['a tag', '  a: {const: "a"}\n', '  a: {const: !custom a}\n'],
    ['a binary tag', '  a: {const: "aGk="}\n', '  a: {const: !!binary aGk=}\n'],
    ['infinity', '  a: {maximum: 5}\n', '  a: {maximum: .inf}\n'],
    ['a merge key', '  a: {type: string}\n', '  a: {<<: {type: string}}\n'],
    ['a merge key as a value', '  a: {const: "<<"}\n', '  a: {const: <<}\n'],
    ['a number with commas', '  a: {const: "1,000"}\n', '  a:\n    const: 1,000\n'],
    ['a number that starts with _', '  a: {const: "_12"}\n', '  a: {const: _12}\n'],
    ['a truth value in a mix of capitals', '  a: {const: "tRue"}\n', '  a: {const: tRue}\n'],
    ['a symbol of Ruby', '  a: {const: ":open"}\n', '  a:\n    const: :open\n'],
    ['a tag without a name', '  a: {const: ""}\n', '  a:\n    const: !\n'],
  ])('%s', (_name, old, now) => {
    expect(rules(S(old), S(now))).toMatch(/unknown JS904/);
    expect(rules(S(old), S(now))).not.toMatch(/safe/);
  });
  it('beside a change that would be safe, nothing is called safe', () => {
    expect(rules(S(`  a: {type: string, default: yes}\n`), S(`  a: {type: string, default: yes}\n  b: {type: string}\n`))).toBe('unknown JS904');
    expect(rules(S(A), S(`${A}  b: {type: string}\n`))).toBe('safe JS002');
  });
  it('a coordinate named y is a name like any other', () => {
    expect(rules(S(A), S(`${A}  y: {type: number}\n`))).toBe('safe JS002');
  });
  it('a key y that loses its quotes in the target of a $ref', async () => {
    const r = new Repo();
    const defs = (y: string): string => `props:\n  type: object\n  properties:\n    ${y}: {type: string}\n`;
    const schema = (more: string): string => `{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"p":{"$ref":"defs.yaml#/props"}${more}}}`;
    r.write('a.schema.json', schema('')).write('defs.yaml', defs('"y"'));
    const base = r.commit();
    r.write('defs.yaml', defs('y'));
    expect((await check(r.dir, '--base', base)).rules).toEqual(['JS904 a.schema.json']);
    r.write('a.schema.json', schema(',"q":{"type":"string"}'));
    expect((await check(r.dir, '--base', base)).rules).toEqual(['JS904 a.schema.json']);
  });
  it('what breaks is still reported', () => {
    expect(rules(S(`  a: {type: string, default: yes}\n  b: {}\n`), S(`  a: {type: string, default: yes}\n`))).toBe('breaking JS001, unknown JS904');
  });
  it('a change of layout alone is no finding', () => {
    const old = S('  a: {type: string, default: yes}\n');
    expect(rules(old, `# a comment\n${old}`)).toBe('');
  });
  it.each([
    ['a second document', `${S(A)}---\ntype: string\n`],
    ['a key twice', `${S(A)}type: object\n`],
    ['an alias inside its own anchor', S('  a: &a {items: *a}\n')],
    ['too many aliases', S(`  a: &a {type: string}\n${Array.from({ length: 200 }, (_, i) => `  b${i}: *a\n`).join('')}`)],
    ['nothing but a comment', '# gone\n'],
    ['no YAML', 'a: [\n'],
  ])('%s cannot be parsed', (_name, now) => {
    expect(rules(S(A), now)).toBe('unknown JS902');
  });
  it('%YAML and the line breaks of 1.1 are not plain', () => {
    expect(rules(S(A), `%YAML 1.1\n---\n${S(A)}`)).toBe('unknown JS904');
    expect(rules(S(A), S('  a: {type: string, title: "x\u2028y"}\n'))).toBe('unknown JS904');
  });
  it('__proto__ is a name like any other', () => {
    expect(rules(S(`  __proto__: {type: string}\n${A}`), S(A))).toBe('breaking JS001');
  });
});

describe('check', () => {
  const repo = new Repo();
  let base = '';
  const json = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object', properties: { id: { type: 'string' }, total: { type: 'number' } } };
  const less = { ...json, properties: { id: { type: 'string' } } };
  beforeAll(() => {
    for (const name of ['a.schema.yaml', 'b.schema.yml', 'api/c.yaml', 'node_modules/d.schema.yaml']) repo.write(name, FORMS.block!(json));
    repo.write('twin.schema.json', json);
    repo.write('dbt/dbt_project.yml', 'name: p\n');
    repo.write('dbt/models/_x.schema.yml', 'version: 2\nmodels:\n  - name: orders\n    columns: [{name: id}, {name: total}]\n');
    repo.write('dbt/models/_s.schema.yml', 'version: 2\nsources:\n  - name: raw\n');
    repo.write('dbt/order.schema.yaml', FORMS.block!(json));
    base = repo.commit();
    for (const name of ['a.schema.yaml', 'b.schema.yml', 'api/c.yaml', 'node_modules/d.schema.yaml', 'dbt/order.schema.yaml']) repo.write(name, FORMS.block!(less));
    repo.write('twin.schema.json', less);
    repo.write('dbt/models/_x.schema.yml', 'version: 2\nmodels:\n  - name: orders\n    columns: [{name: id}]\n');
    repo.write('dbt/models/_s.schema.yml', 'version: 2\nsources:\n  - name: other\n');
    repo.commit();
  });
  it('reads *.schema.yaml and *.schema.yml like their JSON twin, and leaves dbt files to dbt', async () => {
    const r = await check(repo.dir, '--base', base);
    expect(r.rules).toEqual(['DBT004 dbt/models/_x.schema.yml', 'JS001 a.schema.yaml', 'JS001 b.schema.yml', 'JS001 dbt/order.schema.yaml', 'JS001 twin.schema.json']);
    expect(r.code).toBe(1);
    expect(r.skipped).toEqual([]);
    expect((await cli(repo.dir, 'check', '--base', base)).out).toContain('Not looked at: 1 schema file(s)');
    expect((await cli(repo.dir, 'check', '--base', base)).out).toContain('Not looked at: 1 changed dbt property file(s)');
  });
  it('does not count such a dbt file as found, so it never adds to what was checked', async () => {
    const other = new Repo().write('dbt_project.yml', 'name: p\n').write('_s.schema.yml', 'version: 2\nsources: []\n');
    const from = other.commit();
    const r = await check(other.dir, '--base', from);
    expect([r.found, r.checked, r.skipped]).toEqual([1, 1, []]); // dbt_project.yml, as in 0.1.0
  });
  it('reads a YAML file that --schemas matches', async () => {
    const r = await check(repo.dir, '--base', base, '--schemas', 'api/*.yaml');
    expect(r.rules).toContain('JS001 api/c.yaml');
    expect(r.skipped).toEqual([]);
  });
  it('a glob for all YAML takes neither dbt_project.yml nor a dbt file', async () => {
    const r = await check(repo.dir, '--base', base, '--schemas', '**/*.{yml,yaml}');
    expect(r.rules.filter((x) => x.includes('dbt/'))).toEqual(['DBT004 dbt/models/_x.schema.yml', 'JS001 dbt/order.schema.yaml']);
  });
  it('a schema that turns into a dbt file is unknown', async () => {
    const other = new Repo().write('dbt_project.yml', 'name: p\n').write('a.schema.yml', FORMS.block!(json));
    const from = other.commit();
    other.write('a.schema.yml', 'models:\n  - name: m\n').commit();
    const r = await check(other.dir, '--base', from);
    expect(r.rules).toContain('JS904 a.schema.yml');
    expect(r.result).toBe('unknown');
  });
  it.each(['const: a\n', 'not: {}\n', 'true\n'])('so is the schema %j', async (schema) => {
    const other = new Repo().write('dbt_project.yml', 'name: p\n').write('a.schema.yml', schema);
    const from = other.commit();
    other.write('a.schema.yml', 'models:\n  - name: m\n').commit();
    expect((await check(other.dir, '--base', from)).result).toBe('unknown');
  });
  it('a quote that goes missing in a YAML file that a $ref leads to is seen', async () => {
    const other = new Repo().write('a.schema.json', { properties: { a: { $ref: 'common.yaml' } } }).write('common.yaml', 'const: "yes"\n');
    const from = other.commit();
    other.write('common.yaml', 'const: yes\n').commit();
    expect((await check(other.dir, '--base', from)).rules).toEqual(['JS904 a.schema.json']);
  });
});

/* Written by another model that read docs/RULES.md and was asked to fool the tool. PyYAML or the yaml package, with ajv,
 * found data that each of them breaks. */
const ATTACKS = (read('attacks.json') as { yaml: { id: string; idea: string; old: string; new: string }[] }).yaml;
it.each(ATTACKS)('attack $id: $idea', (c) => {
  expect(['breaking', 'unknown']).toContain(summarize(onDisk(new Repo(), 'schema.yaml', c.old, c.new)).class);
});
