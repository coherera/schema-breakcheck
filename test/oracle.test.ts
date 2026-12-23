import { appendFileSync } from 'node:fs';
import { Ajv, type ValidateFunction } from 'ajv';
import { Ajv2019 } from 'ajv/dist/2019.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { diffJsonSchema, summarize } from '../src/index.js';
import { byConvention, conditions } from './fuzz/convention.mjs';

/*
 * A real validator is the judge. Every case is a schema with a keyword that judges properties or items which are not
 * named beside it, and one change to what is named. If some data was valid and is now rejected, the tool must say
 * `breaking` or `unknown`. The one exemption is the convention in docs/RULES.md, and it is measured, not assumed.
 */

type S = Record<string, unknown>;
type Judge = (schema: S) => ValidateFunction;

const options = { strict: false, validateFormats: false, logger: false, allErrors: true, ownProperties: true } as const;
const CONDITIONS = conditions();
// One instance for each draft: a new one compiles the schema of the draft again, which takes most of the time.
const [ajv7, ajv2019, ajv2020] = [new Ajv(options), new Ajv2019(options), new Ajv2020(options)];
const DRAFTS: Record<string, [string, Judge]> = {
  'draft 7': ['http://json-schema.org/draft-07/schema#', (s) => ajv7.compile(s)],
  '2019-09': ['https://json-schema.org/draft/2019-09/schema', (s) => ajv2019.compile(s)],
  '2020-12': ['https://json-schema.org/draft/2020-12/schema', (s) => ajv2020.compile(s)],
};

const str = { type: 'string' };
const int = { type: 'integer' };
const props = (p: S, more: S = {}): S => ({ properties: p, ...more });
const has = (note: unknown): S => props({ note });

/** Keywords that judge a property which `properties` does not name. */
const OBJECTS: Record<string, S> = {
  '(none)': {},
  'additionalProperties: false': { additionalProperties: false },
  'additionalProperties: true': { additionalProperties: true },
  'additionalProperties: schema': { additionalProperties: str },
  'unevaluatedProperties: false': { unevaluatedProperties: false },
  'unevaluatedProperties: true': { unevaluatedProperties: true },
  'unevaluatedProperties: schema': { unevaluatedProperties: str },
  'patternProperties: schema': { patternProperties: { '^n': str } },
  'patternProperties: {}': { patternProperties: { '^n': {} } },
  'propertyNames: enum': { propertyNames: { enum: ['id', 'note'] } },
  'propertyNames: pattern': { propertyNames: { pattern: '^[a-z]+$' } },
  'dependentRequired': { dependentRequired: { id: ['note'] } },
  'dependentSchemas': { dependentSchemas: { id: has(str) } },
  'dependencies: names': { dependencies: { id: ['note'] } },
  'dependencies: schema': { dependencies: { id: has(str) } },
  'minProperties': { minProperties: 2 },
  'maxProperties': { maxProperties: 1 },
  'required': { required: ['note'] },
  'allOf: names it': { allOf: [has(str)] },
  'allOf: other name': { allOf: [props({ other: int })] },
  'allOf: open': { allOf: [{ additionalProperties: true }] },
  'allOf: pattern {}': { allOf: [{ patternProperties: { '^n': {} } }] },
  'allOf: propertyNames': { allOf: [{ propertyNames: { enum: ['id', 'note'] } }] },
  'anyOf: names it': { anyOf: [has(str), has(int)] },
  'if/then: names it': { if: { required: ['id'] }, then: has(str) },
  'not: names it': { not: { required: ['note'], ...has(int) } },
  '$ref: names it': { $ref: '#/$defs/named' },
  '$ref: open': { $ref: '#/$defs/open' },
  '$ref: other name': { $ref: '#/$defs/other' },
};
/** Keywords that judge an item which `items` does not. */
const ARRAYS: Record<string, S> = {
  '(none)': {},
  'unevaluatedItems: false': { unevaluatedItems: false },
  'unevaluatedItems: true': { unevaluatedItems: true },
  'unevaluatedItems: schema': { unevaluatedItems: str },
  'unevaluatedItems: object': { unevaluatedItems: has(str) },
  'contains: type': { contains: int },
  'contains: object': { contains: { required: ['note'], ...has(str) } },
  'prefixItems': { prefixItems: [str] },
  'prefixItems: object': { prefixItems: [has(str)] },
  'additionalItems: schema': { additionalItems: str },
  'additionalItems: false': { additionalItems: false },
  'items: tuple': { items: [str] },
  'minItems': { minItems: 1 },
  'uniqueItems': { uniqueItems: true },
  'allOf: items': { allOf: [{ items: has(str) }] },
  'allOf: contains': { allOf: [{ contains: { required: ['note'], ...has(str) } }] },
  'allOf: unevaluatedItems': { allOf: [{ unevaluatedItems: has(str) }] },
};
const DEFS = { named: has(str), open: { additionalProperties: true }, other: props({ other: int }) };

const VALUES: unknown[] = ['x', 'long', 5, null, {}, { note: 'x' }, { note: 5 }, ['x']];
const objects: S[] = [{}];
for (const id of [undefined, 'x', 5]) for (const note of [undefined, ...VALUES]) for (const other of [undefined, 5]) {
  objects.push(Object.fromEntries(Object.entries({ id, note, other }).filter(([, v]) => v !== undefined)));
}
const arrays: unknown[][] = [[], ...VALUES.map((v) => [v]), ...VALUES.flatMap((v) => VALUES.map((w) => [v, w]))];

/** Where the schema under test stands: how to wrap the schema, and the data for it. */
const PLACES: Record<string, [(s: S) => S, (v: unknown) => unknown]> = {
  'at the top': [(s) => s, (v) => v],
  'in a property': [(s) => props({ o: s }), (v) => ({ o: v })],
  'in a property that a pattern also covers': [(s) => props({ o: s }, { patternProperties: { '^o': { minProperties: 0 } } }), (v) => ({ o: v })],
  'in items': [(s) => ({ items: s }), (v) => [v]],
  'in an allOf branch': [(s) => ({ allOf: [s] }), (v) => v],
};

interface Case {
  name: string;
  old: S;
  now: S;
  data: unknown[];
  /** A property is added, so the convention can apply. */
  added?: boolean;
  /** Two keywords together are only tried at the top, for speed. */
  topOnly?: boolean;
}

function objectCases(): Case[] {
  const out: Case[] = [];
  const ways: [string, S, S, boolean?][] = [
    ...([['integer', int], ['same type', str], ['narrower', { type: 'string', maxLength: 2 }], ['wider', { type: ['string', 'integer'] }], ['{}', {}], ['false', false], ['object', props({ note: int })]] as const)
      .map(([n, note]): [string, S, S, boolean] => [`add note: ${n}`, props({ id: str }), props({ id: str, note }), true]),
    ['remove note', props({ id: str, note: str }), props({ id: str })],
    ['remove note: {}', props({ id: str, note: {} }), props({ id: str })],
    ['narrow note', props({ id: str, note: str }), props({ id: str, note: { type: 'string', maxLength: 2 } })],
    ['widen note', props({ id: str, note: str }), props({ id: str, note: {} })],
    ['add additionalProperties: {}', props({ id: str }), props({ id: str }, { additionalProperties: {} })],
    ['add additionalProperties: schema', props({ id: str }), props({ id: str }, { additionalProperties: props({ note: int }) })],
    ['remove additionalProperties: {}', props({ id: str }, { additionalProperties: {} }), props({ id: str })],
    ['add a pattern', props({ id: str }), props({ id: str }, { patternProperties: { '^no': int } })],
    ['remove a pattern', props({ id: str }, { patternProperties: { '^no': {} } }), props({ id: str })],
  ];
  for (const [key, more] of Object.entries(OBJECTS)) for (const [way, old, now, added] of ways) out.push({ name: `${key} | ${way}`, old: { ...more, ...old }, now: { ...more, ...now }, data: objects, added: added ?? false });
  // The keyword in one part of the schema, the property in another.
  for (const [key, more] of Object.entries(OBJECTS)) for (const [way, old, now, added] of ways.filter((w) => w[3])) {
    const { allOf, ...rest } = more as { allOf?: unknown[] };
    out.push({ name: `${key} | around an allOf branch | ${way}`, old: { ...rest, allOf: [old, ...(allOf ?? [])] }, now: { ...rest, allOf: [now, ...(allOf ?? [])] }, data: objects, added: added ?? false });
  }
  // Two keywords together.
  const keys = Object.keys(OBJECTS).filter((k) => /^(additional|unevaluated|pattern|propertyNames|allOf|\$ref)/.test(k));
  for (const x of keys) for (const y of keys) {
    if (x >= y || x.split(':')[0] === y.split(':')[0]) continue;
    for (const [way, old, now, added] of ways.filter((w) => w[3])) out.push({ name: `${x} + ${y} | ${way}`, old: { ...OBJECTS[x], ...OBJECTS[y], ...old }, now: { ...OBJECTS[x], ...OBJECTS[y], ...now }, data: objects, added: added ?? false, topOnly: true });
  }
  return out;
}

function arrayCases(): Case[] {
  const out: Case[] = [];
  const ways: [string, S, S, boolean?][] = [
    ['add items: integer', {}, { items: int }],
    ['add items: same type', {}, { items: str }],
    ['add items: {}', {}, { items: {} }],
    ['add items: object', {}, { items: props({ note: int }) }, true],
    ['remove items', { items: str }, {}],
    ['remove items: {}', { items: {} }, {}],
    ['narrow items', { items: str }, { items: { type: 'string', maxLength: 2 } }],
    ['widen items', { items: str }, { items: {} }],
    ['add a property to items', { items: props({ id: str }) }, { items: props({ id: str, note: int }) }, true],
  ];
  for (const [key, more] of Object.entries(ARRAYS)) for (const [way, old, now, added] of ways) {
    if ('items' in more) continue;
    out.push({ name: `${key} | ${way}`, old: { ...more, ...old }, now: { ...more, ...now }, data: arrays, added: added ?? false });
  }
  const tuple = (n: unknown[], more: S = {}): S => ({ items: n, ...more });
  for (const [key, more] of Object.entries(ARRAYS)) {
    if ('items' in more) continue;
    for (const [way, old, now] of [
      ['add to the tuple', tuple([str]), tuple([str, int])],
      ['remove from the tuple', tuple([str, {}]), tuple([str])],
      ['narrow in the tuple', tuple([str]), tuple([{ type: 'string', maxLength: 2 }])],
      ['add to prefixItems', { prefixItems: [str] }, { prefixItems: [str, int] }],
      ['remove from prefixItems', { prefixItems: [str, {}] }, { prefixItems: [str] }],
      ['narrow in prefixItems', { prefixItems: [str] }, { prefixItems: [{ type: 'string', maxLength: 2 }] }],
    ] as [string, S, S][]) out.push({ name: `${key} | ${way}`, old: { ...more, ...old }, now: { ...more, ...now }, data: arrays });
  }
  return out;
}

interface Row {
  draft: string;
  name: string;
  place: string;
  tool: string;
  /** Data that was valid and is now rejected. */
  broken: unknown;
  exempt: boolean;
  /** Data that was rejected and is now valid. */
  gained: unknown;
  added: boolean;
}

const compiled = new Map<string, ValidateFunction | undefined>();
function judge(draft: string, schema: S): ValidateFunction | undefined {
  const key = draft + JSON.stringify(schema);
  if (!compiled.has(key)) {
    let f: ValidateFunction | undefined;
    try {
      f = (DRAFTS[draft] as [string, Judge])[1](schema);
    } catch {
      // Not a schema in this draft, such as a tuple in `items` in 2020-12.
    }
    compiled.set(key, f);
  }
  return compiled.get(key);
}

function rows(draft: string, cases: Case[]): Row[] {
  const out: Row[] = [];
  const [$schema] = DRAFTS[draft] as [string, Judge];
  for (const c of cases) for (const [place, [wrap, around]] of Object.entries(PLACES).slice(0, c.topOnly ? 1 : undefined)) {
    const [old, now] = [c.old, c.now].map((s) => ({ $schema, $defs: DEFS, ...wrap(s) })) as unknown as [S, S];
    const [before, after] = [judge(draft, old), judge(draft, now)];
    if (!before || !after) continue;
    const lost = c.data.map(around).filter((v) => before(v) && !after(v));
    const kept = c.added ? lost.filter((v) => !byConvention(before, after, v, ['note'], CONDITIONS)) : lost;
    out.push({ draft, name: c.name, place, tool: summarize(diffJsonSchema(old, now)).class, broken: kept[0] ?? lost[0], exempt: lost.length > 0 && kept.length === 0, gained: c.data.map(around).find((v) => !before(v) && after(v)), added: c.added ?? false });
  }
  return out;
}

describe.each(Object.keys(DRAFTS))('what ajv rejects is never called safe, %s', (draft) => {
  it.each([['properties', objectCases()], ['items', arrayCases()]] as const)('%s', (_what, cases) => {
    const all = rows(draft, cases);
    // ORACLE_TABLE=<file> writes every case, what the tool says and what ajv says.
    if (process.env.ORACLE_TABLE) appendFileSync(process.env.ORACLE_TABLE, all.map((r) => `${[r.draft, r.place, r.name, r.tool, r.broken === undefined ? 'accepts' : r.exempt ? 'convention' : 'rejects'].join('\t')}\n`).join(''));
    const breaks = all.filter((r) => r.broken !== undefined && !r.exempt);
    // A generator that finds no break proves nothing.
    expect(breaks.length).toBeGreaterThan(100);
    expect(breaks.filter((r) => r.tool === 'safe' || r.tool === 'warning').map((r) => `${r.name} | ${r.place}: ${r.tool}, but ${JSON.stringify(r.broken)} is now rejected`)).toEqual([]);
    // Readers may meet something new: at least a warning, except for an added property (JS002).
    expect(all.filter((r) => r.tool === 'safe' && !r.added && r.gained !== undefined).map((r) => `${r.name} | ${r.place}: safe, but ${JSON.stringify(r.gained)} is now accepted`)).toEqual([]);
  });
});

describe('checks of the proof that random schemas seldom get to', () => {
  const $schema = 'https://json-schema.org/draft/2020-12/schema';
  const says = (make: (added: object) => object): [object, object, string[]] => {
    const [before, after] = [{ $schema, ...make({}) }, { $schema, ...make({ note: { type: 'integer' } }) }];
    return [before, after, diffJsonSchema(before, after).map((c) => `${c.class} ${c.pointer}`)];
  };
  const breaks = (before: object, after: object, data: unknown): void => {
    const [old, now] = [ajv2020.compile(before), ajv2020.compile(after)];
    expect([old(data), now(data)]).toEqual([true, false]);
    expect(byConvention((d) => old(d), (d) => now(d), data, ['note'])).toBe(false);
  };
  it('uniqueItems inside a keyword that turns the answer around', () => {
    const [before, after, classes] = says((p) => ({ not: { uniqueItems: true }, items: { properties: p } }));
    expect(classes).toEqual(['unknown /items/properties/note']);
    breaks(before, after, [{ note: 'x' }, { note: 'x' }]);
  });
  it('a branch of anyOf that no longer evaluates the other properties', () => {
    const [before, after, classes] = says((p) => ({ anyOf: [{ properties: { other: true, ...p } }, { properties: { note: { type: 'string' } } }], unevaluatedProperties: false }));
    expect(classes).toEqual(['unknown /anyOf']);
    breaks(before, after, { note: 'x', other: 5 });
  });
  it('a closed definition that is also used inside oneOf', () => {
    const [, , classes] = says((p) => ({ $defs: { A: { properties: { id: true, ...p }, additionalProperties: false } }, properties: { x: { $ref: '#/$defs/A' } }, oneOf: [{ properties: { x: { $ref: '#/$defs/A' } } }, { required: ['no'] }] }));
    expect(classes).toEqual(['unknown /properties/x/properties/note', 'unknown /oneOf']);
  });
});
