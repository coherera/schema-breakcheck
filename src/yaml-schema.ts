import { isAlias, isMap, isScalar, parseDocument, visit, type Document, type Scalar } from 'yaml';

/**
 * A JSON Schema written in YAML. `odd` lists what JSON cannot hold and what YAML readers take in different ways; each
 * entry says where it is and how it is written, so that two revisions can be compared.
 */
export type YamlSchema = { ok: true; value: unknown; odd: string[]; short: Map<string, boolean>; doc: Document } | { ok: false; reason: string };

/** Line breaks in YAML 1.1 and ordinary characters in 1.2. */
const BREAKS_1_1 = /[\u0085\u2028\u2029]/;

const CORE_TAGS = new Set(['str', 'int', 'float', 'bool', 'null', 'map', 'seq'].map((t) => `tag:yaml.org,2002:${t}`));

/** Numbers that every reader takes for the same number: as in JSON, and with a point and a sign where there is an exponent. */
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+(?:[eE][+-]\d+)?)?$/;
const PLAIN_WORD = /^(?:|~|null|Null|NULL|true|True|TRUE|false|False|FALSE)$/;

/** Text in YAML 1.2, and something else for a reader of YAML 1.1: a truth value, a number, a date or a special key. */
const OTHER_IN_1_1 = [
  // Some readers take these in any mix of capitals, `tRue` too.
  /^(?:yes|no|on|off|y|n|true|false|null)$/i,
  // Numbers with `_`, in base 2, or in base 60.
  /^[-+]?(?:0b[01_]+|0x[\da-fA-F_,]+|\d[\d_]*(?:\.[\d_]*)?)$/,
  /^[-+]?\d[\d_]*(?::[0-5]?\d)+(?:\.[\d_]*)?$/,
  /^[-+]?\.\d[\d_]*(?:[eE][-+]\d+)?$/,
  /^\d{4}-\d\d?-\d\d?(?:$|[Tt\s])/,
  /^(?:=|<<)$/,
  // Ruby: a number with commas, or with `_` in front, and a symbol.
  /^[-+]?[\d_][\d_,]*(?:\.[\d_,]*)?(?:[eE][-+]?\d+)?$/,
  /^:./,
];

/**
 * `y` and `n` as keys: most readers take them for text, and coordinates are named so. `short` says for each whether it has
 * quotes, so that a key that gains or loses them can be told.
 */
const SHORT = /^[yYnN]$/;

function differs(node: Scalar, key: boolean): boolean {
  if (node.type !== 'PLAIN') return false;
  const source = node.source ?? '';
  if (typeof node.value !== 'string') return !PLAIN_WORD.test(source) && !PLAIN_NUMBER.test(source);
  return !(key && SHORT.test(source)) && OTHER_IN_1_1.some((p) => p.test(source));
}

export function parseSchemaYaml(text: string): YamlSchema {
  try {
    const doc = parseDocument(text, { merge: true, prettyErrors: false });
    if (doc.errors.length > 0) return { ok: false, reason: 'not valid YAML, or more than one document' };
    if (doc.contents === null) return { ok: false, reason: 'the file is empty' };
    const odd: string[] = [];
    const short = new Map<string, boolean>();
    const at = (path: readonly unknown[]): string[] => path.flatMap((p) => (p && typeof p === 'object' && 'key' in p ? [String((p as { key: unknown }).key)] : []));
    const note = (what: string, path: readonly unknown[]): void => {
      const where = at(path);
      odd.push(JSON.stringify([...where, what]));
    };
    const tagged = (tag: string | undefined, path: readonly unknown[]): void => {
      if (tag !== undefined && !CORE_TAGS.has(tag)) note(`tag ${tag}`, path);
    };
    if (doc.warnings.length > 0) odd.push('a warning of the parser');
    if (doc.directives?.yaml.explicit) odd.push('a %YAML directive');
    if (BREAKS_1_1.test(text)) odd.push('a line break of YAML 1.1');
    visit(doc, {
      // The parser calls one function for each node, the closest one: text and numbers go to "Scalar" below.
      Collection: (_, node, path) => tagged(node.tag, path),
      Pair: (_, pair, path) => {
        const key = isAlias(pair.key) ? pair.key.resolve(doc) : pair.key;
        const name = isScalar(key) ? key.value : key;
        // The key of a merge is a symbol to the parser.
        if (isScalar(key) && key.type === 'PLAIN' && key.source === '<<') note('merge key', [...path, pair]);
        else if (typeof name !== 'string') note(`key that is not text: ${isScalar(key) ? String(key.source) : isMap(key) ? 'a map' : 'a list'}`, path);
      },
      Scalar: (position, node, path) => {
        const key = position === 'key';
        tagged(node.tag, path);
        if (key && SHORT.test(String(node.value))) short.set(JSON.stringify([...at(path), node.value]), node.type === 'PLAIN');
        if (differs(node, key)) note(`${key ? 'key ' : ''}written ${String(node.source)}`, path);
      },
    });
    return { ok: true, value: doc.toJS({ maxAliasCount: 100 }) as unknown, odd: odd.sort(), short, doc };
  } catch {
    return { ok: false, reason: 'not valid YAML, or it has too many aliases' };
  }
}

/** The same value as a JSON file would hold: no object stands in two places. An alias inside its own anchor has none. */
export function asJson(value: unknown): { ok: true; value: unknown } | { ok: false; reason: string } {
  try {
    return { ok: true, value: JSON.parse(JSON.stringify(value)) as unknown };
  } catch {
    return { ok: false, reason: 'an alias refers to itself, or the file is too large' };
  }
}
