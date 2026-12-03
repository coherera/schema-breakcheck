export function isObj(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Map) && !(v instanceof Set);
}
/** Own property only, so a schema key such as "constructor" never reaches Object.prototype. */
export function own(o, key) {
    return isObj(o) && Object.hasOwn(o, key) ? o[key] : undefined;
}
/** One string per value, the same for two values exactly when they are deeply equal (key order ignored). */
export function canon(v) {
    if (v === undefined)
        return 'undefined';
    if (typeof v === 'bigint')
        return String(v);
    if (typeof v === 'number')
        return Object.is(v, -0) ? '0' : String(v);
    if (v instanceof Date)
        return `date(${String(v.getTime())})`;
    if (v instanceof Map)
        return `map(${canon([...v.entries()])})`;
    if (v instanceof Set)
        return `set(${canon([...v])})`;
    if (Array.isArray(v))
        return `[${v.map(canon).join(',')}]`;
    if (isObj(v)) {
        return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v) ?? String(v);
}
export function deepEqual(a, b) {
    return a === b || canon(a) === canon(b);
}
export function clip(s, max) {
    return s.length <= max ? s : `${s.slice(0, max - 3)}...`;
}
/** A value as it appears in a message. */
export function show(v) {
    return clip(typeof v === 'string' ? JSON.stringify(v) : canon(v), 100);
}
export function showList(values) {
    const head = values.slice(0, 10).map(show).join(', ');
    return values.length > 10 ? `${head} and ${values.length - 10} more` : head;
}
export function ptr(...parts) {
    return parts.map((p) => `/${p.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}
const SKIP_DIRS = new Set(['node_modules', 'target', 'dbt_packages', 'dist']);
export function inSkippedDir(path) {
    return path.split('/').slice(0, -1).some((s) => SKIP_DIRS.has(s));
}
/** Globs: `**`, `*`, `?` and `{a,b}`. Everything else is literal. */
export function globToRegExp(glob) {
    let out = '';
    let depth = 0;
    const g = glob.replace(/^\.\//, '');
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === '*') {
            if (g[i + 1] === '*') {
                while (g[i + 1] === '*')
                    i++;
                if (g[i + 1] === '/') {
                    i++;
                    out += '(?:[^/]+/)*';
                }
                else
                    out += '.*';
            }
            else
                out += '[^/]*';
        }
        else if (c === '?')
            out += '[^/]';
        else if (c === '{' && g.includes('}', i)) {
            depth++;
            out += '(?:';
        }
        else if (c === '}' && depth > 0) {
            depth--;
            out += ')';
        }
        else if (c === ',' && depth > 0)
            out += '|';
        else
            out += c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    }
    while (depth-- > 0)
        out += ')';
    return new RegExp(`^${out}$`, 's');
}
