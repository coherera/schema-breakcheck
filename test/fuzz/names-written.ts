/* The same check for each way of writing the files. Two test files share it, so that they can run side by side. */
import { expect, it } from 'vitest';
import { Targets } from '../../src/check.js';
import { summarize } from '../../src/index.js';
import { diffSchemas } from '../../src/json-schema.js';
import { fuzzNames } from './names.mjs';

export const tool = { diffSchemas, Targets, summarize };

export function written(features: typeof import('./names.mjs').FEATURES): void {
  it.each(features)('written with %s: nothing is called safe that the judges reject', (only) => {
    const got = fuzzNames(tool, { pairs: 3000, seed: 7, only });
    expect(got.hits).toEqual([]);
    expect(got.wrong).toBe(0);
    // Each pair has it, and enough of them were judged.
    expect(got.features[only]?.pairs).toBe(got.pairs);
    expect(got.judged).toBeGreaterThan(1000);
    expect(got.broke).toBeGreaterThan(5);
    if (only === 'aliases' || only === 'merge') expect(got.written[only]).toBeGreaterThan(500);
  });
}
