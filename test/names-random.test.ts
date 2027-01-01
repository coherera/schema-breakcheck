import { describe, expect, it } from 'vitest';
import { diffSchemas } from '../src/json-schema.js';
import { FEATURES, fuzzNames, judges } from './fuzz/names.mjs';
import { tool, written } from './fuzz/names-written.js';

type S = Record<string, unknown>;
type Files = Record<string, S>;

const D19 = 'https://json-schema.org/draft/2019-09/schema';
const [str, int] = [{ type: 'string' }, { type: 'integer' }];

/* Random repositories with references by name, judged by ajv: see test/fuzz/names.mjs. The rest is in names-written.test.ts. */
describe('random repositories', () => {
  it.each([1, 2])('nothing is called safe that the judges reject, seed %i', (seed) => {
    const got = fuzzNames(tool, { pairs: 3000, seed });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    expect(got.judged).toBeGreaterThan(1000);
  });
  written(FEATURES.slice(0, 3));
  it('a property that is new in a schema inside examples counts as added', () => {
    // The pair with this seed has a $ref to #/examples. Only the convention rejects its data.
    expect(fuzzNames(tool, { pairs: 5, seed: 850879938 })).toMatchObject({ wrong: 0, excused: 1 });
  });
  it('the judge reads # as the file it is in, also behind a pointer to a $ref', () => {
    const files = (ref: string, kind: S): Files => ({
      'a.json': { $schema: D19, properties: { kind: { $ref: ref }, tag: { $ref: '#' } } },
      'b.json': { $schema: D19, properties: { kind }, definitions: { d: { $ref: 'a.json' } } },
    });
    const ask = (ref: string, kind: S): unknown => judges()('2019-09', files(ref, kind))?.({ kind: { tag: { kind: 'a long text' } } });
    expect([ask('b.json#/definitions/d', int), ask('a.json', int), ask('b.json', str)]).toEqual([true, true, true]);
    expect(judges()('2019-09', files('b.json', int))?.({ kind: { kind: 'a long text' } })).toBe(false);
  });
  it('a tool that is silent about what it does not know is caught', () => {
    const silent: typeof diffSchemas = (...x) => diffSchemas(...x).filter((c) => c.class !== 'unknown');
    expect(fuzzNames({ ...tool, diffSchemas: silent }, { pairs: 3000, seed: 1, show: 0 }).wrong).toBeGreaterThan(5);
  });
});
