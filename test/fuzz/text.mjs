/*
 * One value can be written in many ways. The generators make plain values, which is what a judge gets, and this file
 * writes them down for the tool: with escapes in keys and texts, as YAML with aliases and merge keys, and with addresses
 * in other spellings. Nothing here comes from the source of the tool or from the YAML parser that it uses.
 */
const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
export const canon = (v) => (isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)}}` : Array.isArray(v) ? `[${v.map(canon)}]` : JSON.stringify(v));
const hex = (c, n) => c.charCodeAt(0).toString(16).padStart(n, '0');

/** `escape`: how often a letter is written as an escape. */
function quoted(text, r, { escape = 0, yaml = false }) {
  return JSON.stringify(text).replace(/\\.|[^"\\]/gs, (c) => (c.length > 1 || c > '~' || !r.chance(escape) ? c : r.pick([`\\u${hex(c, 4)}`, ...(yaml ? [`\\x${hex(c, 2)}`, `\\U${hex(c, 8)}`] : [])])));
}

export const toJson = (v, r, how = {}) => {
  if (Array.isArray(v)) return `[${v.map((x) => toJson(x, r, how)).join(', ')}]`;
  return isObj(v) ? `{${Object.entries(v).map(([k, x]) => `${quoted(k, r, how)}: ${toJson(x, r, how)}`).join(', ')}}` : typeof v === 'string' ? quoted(v, r, how) : JSON.stringify(v);
};

/**
 * YAML in which a value that stood before is an alias of it (`aliases`), and an object that has all keys of one before it
 * is a merge of that one with what differs (`merge`): how often each. `used` counts them.
 */
export function toYaml(v, r, how = {}, used = {}) {
  const seen = new Map();
  let names = 0;
  // Which of them an alias leads to is not known when they are written, so every object gets an anchor, and the ones that nothing uses lose it.
  const wanted = new Set();
  const write = (x) => {
    if (typeof x === 'string') return quoted(x, r, { ...how, yaml: true });
    if (typeof x !== 'object' || x === null) return JSON.stringify(x);
    const key = canon(x);
    const before = seen.get(key);
    const use = (name, kind) => { wanted.add(name); used[kind] = (used[kind] ?? 0) + 1; };
    if (before && r.chance(how.aliases ?? 0)) { use(before.name, 'aliases'); return `*${before.name} `; }
    let out;
    if (Array.isArray(x)) out = `[${x.map(write).join(', ')}]`;
    else {
      let entries = Object.entries(x);
      let head = [];
      if (r.chance(how.merge ?? 0)) {
        const from = r.pick([...seen.values()].filter(({ value }) => isObj(value) && Object.keys(value).length > 0 && Object.keys(value).every((k) => Object.hasOwn(x, k))));
        if (from) { use(from.name, 'merge'); head = [`<<: *${from.name} `]; entries = entries.filter(([k, y]) => !Object.hasOwn(from.value, k) || canon(from.value[k]) !== canon(y) || r.chance(0.2)); }
      }
      const body = entries.map(([k, y]) => `${quoted(k, r, { ...how, yaml: true })}: ${write(y)}`);
      out = `{${(r.chance(0.5) ? [...head, ...body] : [...body, ...head]).join(', ')}}`;
    }
    const name = `a${names++}`;
    // An object is known by its anchor only after it ends.
    if (!before) seen.set(key, { name, value: x });
    return `&${name} ${out}`;
  };
  return write(v).replace(/&(a\d+) (?=[[{])/g, (all, name) => (wanted.has(name) ? all : ''));
}

/** Another spelling of a reference or an `$id`, which RFC 3986 section 6.2.2 or 6.2.3 calls the same. */
export function respell(ref, r) {
  const hash = ref.indexOf('#');
  let [path, fragment] = hash < 0 ? [ref, ''] : [ref.slice(0, hash), ref.slice(hash)];
  const encode = (s) => { const at = [...s].map((c, i) => (/[a-z]/i.test(c) ? i : -1)).filter((i) => i >= 0); if (at.length === 0) return s; const i = r.pick(at); return `${s.slice(0, i)}%${r.chance(0.5) ? hex(s[i], 2) : hex(s[i], 2).toUpperCase()}${s.slice(i + 1)}`; };
  if (r.chance(0.3)) fragment = encode(fragment);
  if (path === '') return fragment;
  const m = /^([a-z][a-z0-9+.-]*:)(\/\/[^/]*)?(.*)$/i.exec(path);
  let [scheme, host, rest] = m ? [m[1], m[2] ?? '', m[3]] : ['', '', path];
  if (r.chance(0.5)) rest = encode(rest);
  if (r.chance(0.2)) scheme = scheme.toUpperCase();
  if (host !== '') { if (r.chance(0.2)) host = host.toUpperCase(); if (scheme.toLowerCase() === 'https:' && r.chance(0.2)) host += ':443'; if (r.chance(0.2)) rest = `/x/..${rest}`; }
  else if (scheme === '' && r.chance(0.4)) rest = r.pick(['./', 'x/../', './x/%2e%2E/']) + rest;
  return scheme + host + rest + fragment;
}

/** The same value with every address in it spelled in another way: always the same way for the same address and seed. */
export function respelled(v, make) {
  if (Array.isArray(v)) return v.map((x) => respelled(x, make));
  return isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ['$ref', '$id', 'id'].includes(k) && typeof x === 'string' ? make(x) : respelled(x, make)])) : v;
}
