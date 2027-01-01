import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { mayHaveId, Targets } from '../src/check.js';
import { describesModels } from '../src/dbt.js';
import { random } from './fuzz/generate.mjs';
import { check, Repo } from './helpers.js';

/*
 * JSON and YAML can write a key in many ways. Only a parser says what a file has in it, so no search in its text may
 * decide that the tool does not look at it.
 */
const D7 = 'http://json-schema.org/draft-07/schema#';
const URL = 'https://ex.com/defs';
const root = { $schema: D7, properties: { v: { $ref: URL } } };

async function go(old: Record<string, unknown>, now: Record<string, unknown>, links: Record<string, string> = {}): Promise<Awaited<ReturnType<typeof check>>> {
  const r = new Repo();
  for (const [p, c] of Object.entries(old)) r.write(p, c);
  for (const [p, to] of Object.entries(links)) symlinkSync(to, join(r.dir, p));
  r.commit();
  for (const [p, c] of Object.entries(now)) r.write(p, c);
  r.commit();
  return check(r.dir, '--base', 'HEAD~1');
}

describe('an $id is found however it is written', () => {
  it.each([
    ['d.json', '{"$\\u0069d": "URL", "type": "TYPE"}'],
    ['d.json', '{"\\u0024id": "URL", "type": "TYPE"}'],
    ['d.json', '{"\\u0024\\u0069\\u0064": "https:\\/\\/ex.com\\/defs", "type": "TYPE"}'],
    ['d.yaml', '"\\x24\\x69d": URL\ntype: TYPE\n'],
    ['d.yaml', '? "$i\\\n  d"\n: URL\ntype: TYPE\n'],
    ['d.yaml', 'examples: [&k $id]\n*k : URL\ntype: TYPE\n'],
    ['d.yaml', '? $id # the name\n: URL\ntype: TYPE\n'],
    ['d.yaml', '? |-\n  $id\n: URL\ntype: TYPE\n'],
    ['d.yaml', '!!str $id: URL\ntype: TYPE\n'],
    ['d.yaml', '{$id: URL, type: TYPE}\n'],
  ])('%s %j', async (file, text) => {
    const as = (type: string): Record<string, unknown> => ({ 'a.schema.json': root, [file]: text.replace('URL', URL).replace('TYPE', type) });
    const got = await go(as('string'), as('integer'));
    expect([got.result, got.rules]).toEqual(['breaking', ['JS005 a.schema.json']]);
  });
});

it('no file is left out in which the parser finds an $id', () => {
  const r = random(7);
  const letter = (c: string): string => { const h = c.charCodeAt(0).toString(16); return r.pick([c, c, c, `\\x${h}`, `\\u00${h}`, `\\U000000${h}`]); };
  let [found, without] = [0, 0];
  for (let i = 0; i < 20_000; i++) {
    const name = r.pick(['$id', '$id', 'id', 'x_id', 'idx', 'a']);
    const quoted = `"${[...name].map(letter).join('')}"`;
    const key = r.pick([name, `'${name}'`, quoted, quoted, `!!str ${name}`, `&k ${name}`]);
    const text = r.pick([
      `${key}: x`, `${key} : x`, `{${key}: x}`, `{a: 1,${key}: x}`, `? ${key}\n: x`, `? ${key} # c\n: x`, `? ${key}\n# c\n: x`, `? |-\n  ${name}\n: x`, `? >-\n  ${name}\n: x`,
      `a: &r ${name}\n*r : x`, `a: [&r ${quoted}]\n? *r\n: x`, `a: &m {${key}: x}\nb:\n  <<: *m`, `- - ${key}: x`, `a:\t${name}\n${key}: x`, `a: "\n  ${name}"`,
    ]);
    const doc = parseDocument(text, { merge: true });
    if (doc.errors.length > 0) continue;
    const has = /"\$?id":/.test(JSON.stringify(doc.toJS()));
    if (has) found++;
    else if (!mayHaveId(text)) without++;
    if (has && !mayHaveId(text)) expect.fail(JSON.stringify(text));
  }
  expect([found > 5000, without > 1000]).toEqual([true, true]);
});

describe('a file is a schema or a list of models however that is written', () => {
  it.each(['"$schema": "http://json\\u002dschema.org/draft-07/schema#"', '"\\u0024schema": "http://json-schema.org/draft-07/schema#"', '"$schema": "http://JSON-Schema.org/draft-07/schema#"'])('%s', async (head) => {
    const as = (type: string): Record<string, unknown> => ({ 'a.json': `{${head}, "type": "${type}"}` });
    expect((await go(as('string'), as('integer'))).rules).toEqual(['JS005 a.json']);
    expect((await go(as('string'), { 'a.json': `{${head}, "type": }` })).rules).toEqual(['JS902 a.json']);
  });
  it('dbt', async () => {
    const as = (columns: string): Record<string, unknown> => ({ 'dbt_project.yml': 'name: p\n', 'models/m.sql': 'x', 'models/m.yml': `"mod\\x65ls":\n  - name: m\n    config: {contract: {enforced: true}}\n    columns: [${columns}]\n` });
    expect((await go(as('{name: a}, {name: b}'), as('{name: a}'))).rules).toEqual(['DBT003 models/m.yml']);
    expect(['models: []', '"m\\x6fdels": []', '? models\n: []', 'a: [&k models]\n*k : []', 'x: "models"', 'a: 1'].map(describesModels)).toEqual([true, true, true, true, false, false]);
  });
  it('a $ref in a linked schema', async () => {
    const files = (type: string): Record<string, unknown> => ({ 'x/v1.txt': '{"$\\u0072ef": "defs.txt"}', 'x/defs.txt': { type } });
    expect((await go(files('number'), files('integer'), { 'api.schema.json': 'x/v1.txt' })).rules).toEqual(['JS005 api.schema.json']);
  });
});

it('big numbers in YAML are found by the parser', () => {
  const big = (text: string): string[] => {
    const t = new Targets((p) => (p === 'n.yaml' ? text : undefined), () => []);
    t.resolve('n.yaml');
    return t.take().bigNumbers;
  };
  expect(big('a: 5" pipe\nmaximum: 9007199254740993\nb: 6" pipe\n')).toEqual(['9007199254740993']);
  expect(big('maximum: 0x20000000000001\n')).toEqual(['0x20000000000001']);
  expect(big('maximum: 0o400000000000000001\n')).toEqual(['0o400000000000000001']);
  expect(big("a: '9007199254740993'\nb: 12\nc: 0x1F\n9007199254740993: x\n# 9007199254740993\n")).toEqual(['9007199254740993']);
});
