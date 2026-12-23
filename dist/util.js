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
export const isUrl = (s) => /^[a-z][a-z0-9+.-]*:/i.test(s);
/** Percent-decoding. What is no valid encoding stays as it is. */
export function decode(s) {
    return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
        try {
            return decodeURIComponent(run);
        }
        catch {
            return run;
        }
    });
}
/** Files of the repository have URLs too. */
const REPO = 'repo:///';
export const fileUrl = (path) => REPO + path.split('/').map(encodeURIComponent).join('/');
export const fileOf = (url) => (url.startsWith(REPO) ? decode(url.slice(REPO.length)) : undefined);
/** Letters, digits and `-._~` are never encoded, everything that a URL cannot have always is, and the digits are in upper case. */
function encoded(url) {
    return url
        .replace(/\p{Surrogate}/gu, '\ufffd')
        .replace(/%[0-9a-f]{2}/gi, (x) => {
        const c = String.fromCharCode(parseInt(x.slice(1), 16));
        return /[\w.~-]/.test(c) ? c : x.toUpperCase();
    })
        .replace(/[^\w.~:/?#[\]@!$&'()*+,;=%-]/gu, encodeURIComponent);
}
/**
 * The address that a reference, an `$id` or a file name stands for, in one normal form and without a fragment. Two of
 * them are the same when these are equal, and every comparison in this tool is one of these. See also `roughUrl`.
 */
export function urlOf(ref, base = REPO) {
    let url;
    try {
        url = new URL(ref, base).href.replace(/#.*$/s, '');
    }
    catch {
        const text = encoded(ref.trim().replace(/#.*$/s, ''));
        return isUrl(text) ? text : `${base}\u0000${text}`;
    }
    // URL does these only for http and the like: the host in lower case, and a path that is not empty.
    url = url.replace(/^([a-z][a-z0-9+.-]*:\/\/(?:[^/?@]*@)?)([^/?]+)/, (_, before, host) => before + host.toLowerCase()).replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?]+)(?=\?|$)/, '$1/');
    if (url.startsWith(REPO)) {
        // The name of a file has no characters with a meaning of their own.
        const [path, ...query] = url.slice(REPO.length).split('?');
        url = [REPO + path.split('/').map((x) => encodeURIComponent(decode(x))).join('/'), ...query].join('?');
    }
    return encoded(url);
}
/** Two addresses that are not the same may still be meant to be: then these are equal. It takes what `urlOf` returns. */
export function roughUrl(url) {
    return decode(url.startsWith(REPO) ? url.replace(/\?.*$/s, '') : url)
        .normalize('NFC')
        .toLowerCase()
        .replace(/^(?:https?|repo):(?=\/\/[^/])/, '')
        .replace(/^((?:[a-z][a-z0-9+.-]*:)?\/\/[^/?:]+)\.(?=[/?:]|$)/, '$1')
        .replace(/\?$/, '');
}
