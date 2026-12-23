/*
 * The one convention of docs/RULES.md, as a judge of data. The conditions are read from that file, by their names, so
 * the text people read and the test cannot say different things: a condition that is only in one of them is an error.
 */
import { readFileSync } from 'node:fs';

/**
 * Names that stand nowhere in a schema of the tests, for "every other name". Of many kinds, because a pattern can single
 * out a name by its letters, its first or last character or its length: a word, one letter, digits, capitals, an
 * underscore, a sign, a long name, and names that begin or end like those of the generator.
 * The long one has no long run of letters, on which a pattern such as ^([a-z]+_?)+$ would take for ever.
 */
const one = (i) => String.fromCodePoint(0x2460 + (i % 1000)); // one character, and no letter or digit
const STYLES = [(i) => one(i), (i) => `${one(i)} another name`, (i) => `${one(i)}/b`, (i) => `zebra${'e'.repeat(i)}`, (i) => 'qwyjuv'[i % 6] + 'z'.repeat(Math.floor(i / 6)), (i) => `90${i}`, (i) => `Q${i}`, (i) => `_q${i}`, (i) => `x-q${i}`, (i) => `nq${i}`, (i) => `iq${i}d`, (i) => `${'A9 '.repeat(12)}${i}`];
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const VALUES = ['x', '', 'a much longer text', 5, 0, -1000000, 1000000, 1.5, true, false, null, [], ['x'], [1, 2, 3, 4, 5, 6], {}, { id: 'x' }, { note: 5 }, { id: 5, note: 'x', o: {}, kind: 1, tag: 1, more: 1 }];

/** Copies `data` with the value at `path` replaced, or its last name changed. */
function put(data, path, value, rename) {
  if (path.length === 0) return value;
  const [k, ...rest] = path;
  if (Array.isArray(data)) return data.map((x, i) => (i === k ? put(x, rest, value, rename) : x));
  const out = {};
  for (const [n, x] of Object.entries(data)) {
    const key = n === k && rest.length === 0 && rename !== undefined ? rename : n;
    Object.defineProperty(out, key, { value: n === k ? (rest.length === 0 ? (rename === undefined ? value : x) : put(x, rest, value, rename)) : x, enumerable: true, configurable: true, writable: true });
  }
  return out;
}

/** Every place where the data has one of these names. */
function* occurrences(data, names, path = []) {
  if (Array.isArray(data)) for (const [i, x] of data.entries()) yield* occurrences(x, names, [...path, i]);
  else if (isObj(data)) for (const [k, x] of Object.entries(data)) {
    if (names.includes(k)) yield [...path, k];
    yield* occurrences(x, names, [...path, k]);
  }
}

const canon = (v) => (isObj(v) ? `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + canon(v[k]))}}` : Array.isArray(v) ? `[${v.map(canon)}]` : JSON.stringify(v));
/** Pairs of equal items in arrays. */
function twins(v) {
  if (Array.isArray(v)) { const all = v.map(canon); return all.length - new Set(all).size + v.reduce((n, x) => n + twins(x), 0); }
  return isObj(v) ? Object.values(v).reduce((n, x) => n + twins(x), 0) : 0;
}

const CONDITIONS = {
  'Any value': ({ before, data, path }) => VALUES.every((v) => { const d = put(data, path, v); return twins(d) > twins(data) || before(d) !== false; }),
  'Any name': ({ before, data, path, fresh }) => before(put(data, path, undefined, fresh)),
  'Nothing else': ({ after, renamed }) => after(renamed),
};

/** The names of the conditions, from docs/RULES.md. */
export function conditions(rules = readFileSync(new URL('../../docs/RULES.md', import.meta.url), 'utf8')) {
  const text = /<!-- convention:start[^>]*-->([\s\S]*?)<!-- convention:end -->/.exec(rules)?.[1] ?? '';
  const names = [...text.matchAll(/^\d+\. \*\*([^*]+)\.\*\*/gm)].map((m) => m[1]);
  if (names.length === 0 || names.join() !== Object.keys(CONDITIONS).join()) throw new Error(`docs/RULES.md states the conditions ${names.join(', ') || '(none)'}, and the test knows ${Object.keys(CONDITIONS).join(', ')}`);
  return names;
}

/** Is it only the convention that data which was valid is now rejected? `added`: the names of the properties that were added. */
export function byConvention(before, after, data, added, names = Object.keys(CONDITIONS)) {
  const each = names.filter((n) => n !== 'Nothing else');
  // Deepest first, so that the path to an outer one stays right.
  const paths = [...occurrences(data, added)].sort((a, b) => b.length - a.length);
  return STYLES.every((style) => {
    const free = (d, i) => each.every((n) => CONDITIONS[n]({ before, data: d, path: paths[i], fresh: style(i) }));
    const rename = (d, i) => put(d, paths[i], undefined, style(i));
    const fine = (d) => CONDITIONS['Nothing else']({ after, renamed: d });
    if (paths.some((_, i) => free(data, i) && fine(rename(data, i)))) return true;
    // Several added properties can be in the way at once: one after the other, each judged with the ones before it renamed.
    const last = paths.reduce((d, _, i) => (free(d, i) ? rename(d, i) : d), data);
    return last !== data && fine(last);
  });
}

/** The data without the added properties. */
export const without = (data, added) => (Array.isArray(data) ? data.map((x) => without(x, added)) : isObj(data) ? Object.fromEntries(Object.entries(data).filter(([k]) => !added.includes(k)).map(([k, x]) => [k, without(x, added)])) : data);
