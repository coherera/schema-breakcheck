import { domainToASCII } from 'node:url';

export type Obj = Record<string, unknown>;

export function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Map) && !(v instanceof Set);
}

/** Own property only, so a schema key such as "constructor" never reaches Object.prototype. */
export function own(o: unknown, key: string): unknown {
  return isObj(o) && Object.hasOwn(o, key) ? o[key] : undefined;
}

/** One string per value, the same for two values exactly when they are deeply equal (key order ignored). */
export function canon(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (typeof v === 'bigint') return String(v);
  if (typeof v === 'number') return Object.is(v, -0) ? '0' : String(v);
  if (v instanceof Date) return `date(${String(v.getTime())})`;
  if (v instanceof Map) return `map(${canon([...v.entries()])})`;
  if (v instanceof Set) return `set(${canon([...v])})`;
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (isObj(v)) {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? String(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return a === b || canon(a) === canon(b);
}

export function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 3)}...`;
}

/** A value as it appears in a message. */
export function show(v: unknown): string {
  return clip(typeof v === 'string' ? JSON.stringify(v) : canon(v), 100);
}

export function showList(values: unknown[]): string {
  const head = values.slice(0, 10).map(show).join(', ');
  return values.length > 10 ? `${head} and ${values.length - 10} more` : head;
}

export function ptr(...parts: string[]): string {
  return parts.map((p) => `/${p.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');
}

const SKIP_DIRS = new Set(['node_modules', 'target', 'dbt_packages', 'dist']);

export function inSkippedDir(path: string): boolean {
  return path.split('/').slice(0, -1).some((s) => SKIP_DIRS.has(s));
}

/** Globs: `**`, `*`, `?` and `{a,b}`. Everything else is literal. */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  let depth = 0;
  const g = glob.replace(/^\.\//, '');
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string;
    if (c === '*') {
      if (g[i + 1] === '*') {
        while (g[i + 1] === '*') i++;
        if (g[i + 1] === '/') {
          i++;
          out += '(?:[^/]+/)*';
        } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{' && g.includes('}', i)) {
      depth++;
      out += '(?:';
    } else if (c === '}' && depth > 0) {
      depth--;
      out += ')';
    } else if (c === ',' && depth > 0) out += '|';
    else out += c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  }
  while (depth-- > 0) out += ')';
  return new RegExp(`^${out}$`, 's');
}

export const isUrl = (s: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(s);

/** Percent-decoding. What is no valid encoding stays as it is. */
export function decode(s: string): string {
  return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/**
 * Files of the repository have URLs too. What is above the top of the repository is not known, so a path that climbs out
 * of it keeps its `..`, as in `repo:///../b.json`, and is no file in it.
 */
const REPO = 'repo:///';
export const fileUrl = (path: string): string => REPO + path.split('/').map(encodeURIComponent).join('/');
export const fileOf = (url: string): string | undefined => (url.startsWith(REPO) ? decode(url.slice(REPO.length)) : undefined);

/** The top of the repository, as a base. */
export const TOP = REPO;
/** The same without what climbs out of the repository, as for a reader who knows of nothing above the top. */
export const topOf = (url: string): string => url.replace(/^(repo:\/\/\/)(?:\.\.(?:\/|$))+/, '$1');

/** Letters, digits and `-._~` are never encoded, everything that a URL cannot have always is, and the digits are in upper case. */
function encoded(url: string): string {
  return url
    .replace(/\p{Surrogate}/gu, '\ufffd')
    .replace(/%[0-9a-f]{2}/gi, (x) => {
      const c = String.fromCharCode(parseInt(x.slice(1), 16));
      return /[\w.~-]/.test(c) ? c : x.toUpperCase();
    })
    .replace(/[^\w.~:/?#[\]@!$&'()*+,;=%-]/gu, encodeURIComponent);
}

interface Parts {
  scheme: string | undefined;
  authority: string | undefined;
  path: string;
  query: string | undefined;
}

/** RFC 3986, appendix B, without the fragment. */
function parts(url: string): Parts {
  const m = /^(?:([a-z][a-z0-9+.-]*):)?(?:\/\/([^/?]*))?([^?]*)(?:\?(.*))?$/is.exec(url.replace(/#.*$/s, '')) as RegExpExecArray;
  return { scheme: m[1], authority: m[2], path: m[3] as string, query: m[4] };
}

/** RFC 3986, section 5.3. */
const join = (p: Parts): string => `${p.scheme === undefined ? '' : `${p.scheme}:`}${p.authority === undefined ? '' : `//${p.authority}`}${p.path}${p.query === undefined ? '' : `?${p.query}`}`;

/** RFC 3986, section 5.2.4. `climb`: a `..` that has nothing to remove stays. */
function removeDots(path: string, climb: boolean): string {
  if (!/(^|\/)\.\.?(\/|$)/.test(path)) return path;
  const out: string[] = [];
  let left = path;
  while (left !== '') {
    if (/^\.\.?\//.test(left)) left = left.replace(/^\.\.?\//, '');
    else if (/^\/\.(\/|$)/.test(left)) left = `/${left.slice(3)}`;
    else if (/^\/\.\.(\/|$)/.test(left)) {
      left = `/${left.slice(4)}`;
      if (climb && (out.length === 0 || out.at(-1) === '/..')) out.push('/..');
      else out.pop();
    } else if (left === '.' || left === '..') left = '';
    else {
      const [first] = /^\/?[^/]*/.exec(left) as RegExpExecArray;
      out.push(first);
      left = left.slice(first.length);
    }
  }
  return out.join('');
}

/** RFC 3986, section 5.2.2, by its strict form: `http:b` has a scheme, so it does not start from the base. */
function transform(ref: string, base: string): Parts {
  const [r, b] = [parts(ref), parts(base)];
  const dots = (path: string): string => removeDots(path, base.startsWith(REPO) && r.scheme === undefined && r.authority === undefined);
  if (r.scheme !== undefined) return { ...r, path: dots(r.path) };
  if (r.authority !== undefined) return { ...r, scheme: b.scheme, path: dots(r.path) };
  if (r.path === '') return { ...b, query: r.query ?? b.query };
  // Section 5.2.3 for a path that does not begin with a slash.
  const merged = r.path.startsWith('/') ? r.path : b.authority !== undefined && b.path === '' ? `/${r.path}` : b.path.replace(/[^/]*$/, '') + r.path;
  return { ...b, path: dots(merged), query: r.query };
}

const DOTS = /(^|\/)\.\.?(\/|\?|$)/;
const PORTS: Record<string, string> = { http: '80', https: '443', ws: '80', wss: '443', ftp: '21' };

/** RFC 3986, section 6.2: the normal form of an address without a fragment. */
function normal(url: string): string {
  const p = parts(encoded(url));
  const scheme = p.scheme?.toLowerCase();
  let { authority, path } = p;
  if (authority !== undefined) {
    const [, user, host, port] = /^(.*@)?(.*?)(?::(\d*))?$/s.exec(authority) as RegExpExecArray;
    // One host can be written in Unicode and in the form that the name service takes.
    const name = scheme !== undefined && Object.hasOwn(PORTS, scheme) && /%/.test(host as string) ? domainToASCII(decode(host as string)) || (host as string) : (host as string);
    // With a port that is no number, it is not known what the host is.
    authority = `${user ?? ''}${/^\[|^[^:]*$/.test(name) ? name.toLowerCase() : name}${port === undefined || port === '' || port === PORTS[scheme ?? ''] ? '' : `:${port}`}`;
    if (path === '') path = '/';
  }
  // The name of a file has no characters with a meaning of their own.
  if (scheme === 'repo' && authority === '') path = path.split('/').map((x) => encodeURIComponent(decode(x))).join('/');
  return join({ scheme, authority, path, query: p.query });
}

/** Is this what RFC 3986 lets a reference be? Characters that every reader encodes, such as a space or an accent, may stand as they are. */
function wellFormed(ref: string): boolean {
  if (/[\\\u0000-\u001f\u007f]|^ | $|%(?![0-9a-f]{2})|\p{Surrogate}/iu.test(ref)) return false;
  const { scheme, authority, path } = parts(ref);
  if (scheme === undefined && authority === undefined && /^[^/]*:/.test(path)) return false;
  return authority === undefined || /^(?:[^@[\]]*@)?(?:\[[0-9a-f:.]+\]|[^:@[\]]*)(?::\d*)?$/i.test(authority);
}

/**
 * What a reference stands for, without its fragment. `forms`: before it is put into its normal form, for whoever knows it by one of these. When it has no single
 * address, `readings` holds what it may stand for, and nobody may take it for a reference that leaves the repository.
 */
export type Address = { sure: true; url: string; forms: string[] } | { sure: false; readings: [string, ...string[]]; forms: string[] };

/**
 * The address of a reference, an `$id` or a file name, resolved by RFC 3986, section 5.2, for every scheme: also for
 * those that the URL class cannot start from, such as `urn:`, `tag:` and `classpath:`. Two of them are the same when
 * these are equal, and every comparison in this tool is one of these. See also `roughUrl`.
 *
 * There is no single address when the text is not well-formed; when the URL class, which many readers use, gets to
 * another one, as for `http:b` or `urn:a/../b`; when the result would read as something else, as `x:` and `//b` do; and
 * when it ends in an empty name, or has one and also dots to remove, as in `a//` and `a//b/../c`: ajv drops the empty name.
 */
export function addressOf(ref: string, base = REPO): Address {
  // `%2E` is a dot, and `%61` an a, before anything is resolved.
  const text = ref.replace(/#.*$/s, '');
  const plain = text.replace(/%(?:2[de]|3\d|[46][1-9a-f]|[57][0-9a]|5f|7e)/gi, (x) => String.fromCharCode(parseInt(x.slice(1), 16)));
  const to = transform(plain, base);
  const url = normal(join(to));
  const all = new Set([url]);
  const forms = [join(to), join(transform(text, base))];
  // Some take `%2E%2E` for the name of a folder.
  if (/%2e/i.test(text)) all.add(normal(forms[1] as string));
  if (!/^repo:\/\/\/\.\.(\/|$)/.test(url)) {
    // For `https:/b` it matters to that class whether there is a base.
    for (const from of to.scheme === undefined ? [base] : [base, undefined]) {
      if (!URL.canParse(text, from)) continue;
      forms.push(new URL(text, from).href);
      all.add(normal(forms.at(-1) as string));
    }
  }
  if (all.size === 1 && wellFormed(text) && !(to.authority === undefined && to.path.startsWith('//')) && !(to.path.includes('//') && (DOTS.test(plain) || to.path.endsWith('//')))) return { sure: true, url, forms };
  return { sure: false, readings: [...all] as [string, ...string[]], forms };
}

/** Everything that an address may be. The first is what the RFC makes of it. */
export const readings = (a: Address): [string, ...string[]] => (a.sure ? [a.url] : a.readings);

/** Does a reference that starts from here depend on who reads it? `a/..` is `/`, and not every reader makes that of it first. */
export const isVague = (id: string, to: Address): boolean => !to.sure || /(^|\/)(\.|%2e){1,2}([?#]|$)/i.test(id);

/** Two addresses that are not the same may still be meant to be: then these are equal. It takes what `readings` returns. */
export function roughUrl(url: string): string {
  return decode(url.startsWith(REPO) ? url.replace(/\?.*$/s, '') : url)
    .normalize('NFC')
    .toLowerCase()
    .replace(/^(?:https?|repo):(?=\/\/[^/])/, '')
    .replace(/^((?:[a-z][a-z0-9+.-]*:)?\/\/[^/?:]+)\.(?=[/?:]|$)/, '$1')
    .replace(/\?$/, '')
    // A path that climbs out of the repository may be meant for a file in it.
    .replace(/^(repo:\/\/\/)(?:\.\.\/)+/, '$1');
}
