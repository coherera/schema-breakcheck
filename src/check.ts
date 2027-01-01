import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, posix, resolve, sep } from 'node:path';
import { parseDocument, visit, type Document } from 'yaml';
import { Links, type Seen } from './links.js';
import { asJson, parseSchemaYaml } from './yaml-schema.js';
import { contentPlace, diffContent, isContent, unreadable } from './content.js';
import { describesModels, diffDbt, isProjectFile, isYaml, parseYaml } from './dbt.js';
import { Git, UserError, type Entry } from './git.js';
import { diffSchemas, idsOf, isJsonSchemaKeyword, LISTED, type Finder, type SchemaDiffOptions } from './json-schema.js';
import { plain } from './format.js';
import { change, CLASS_ORDER, summarize, type Change, type Summary } from './types.js';
import { addressOf, canon, fileUrl, globToRegExp, inSkippedDir, isObj, isUrl, own, readings, roughUrl, show } from './util.js';

export interface Report extends Summary {
  /** The most serious class, or `no-files` when there was nothing to check. */
  result: Summary['class'] | 'no-files';
  changes: Change[];
  checked: number;
  found: number;
  skipped: { file: string; reason: string }[];
  notes: string[];
}

export interface CheckOptions {
  cwd: string;
  base?: string | undefined;
  head?: string | undefined;
  schemas?: string[] | undefined;
  dbt?: string[] | undefined;
  ignoreKeywords?: readonly string[] | undefined;
}

function validateIgnoreKeywords(keywords: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const k of keywords ?? []) {
    if (k.trim() === '') throw new UserError('--ignore-keyword cannot be empty.');
    if (isJsonSchemaKeyword(k)) throw new UserError(`Cannot ignore JSON Schema keyword ${JSON.stringify(k)}.`);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

const ignoredNote = (keywords: string[]): string => `Ignored keywords (asked for): ${keywords.map((k) => plain(show(k))).join(', ')}.`;

const MAX_JSON = 20 * 1024 * 1024;

type Parsed = { ok: true; value: unknown; bigNumbers: string[]; odd: string[]; short?: Map<string, boolean> } | { ok: false; reason: string };

export function parseJson(text: string): Parsed {
  try {
    const value: unknown = JSON.parse(text.replace(/^\ufeff/, ''));
    return { ok: true, value, bigNumbers: inexactNumbers(text), odd: [] };
  } catch {
    // The engine's own message quotes the file, so it is not repeated here.
    return { ok: false, reason: text.trim() === '' ? 'the file is empty' : 'not valid JSON' };
  }
}

/** Numbers JavaScript would round. Two different ones could look equal after parsing, so their text is compared too. */
function inexactNumbers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/gs)) {
    if (m[0].startsWith('"')) continue;
    const digits = m[0].replace(/[eE].*$/, '').replace(/[-.]/g, '').replace(/^0+/, '');
    if (digits.length > 15 || !Number.isFinite(Number(m[0]))) out.push(m[0]);
  }
  return out;
}

/** The same in YAML, where only the parser can tell a number from a part of a text. */
function inexactScalars(doc: Document): string[] {
  const out: string[] = [];
  visit(doc, {
    Scalar: (_, { value, source }) => {
      if (typeof value !== 'number') return;
      const text = source ?? String(value);
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)) || inexactNumbers(text).length > 0) out.push(text);
    },
  });
  return out;
}

/** In YAML a text without quotes can look like a number, such as a uuid, so the parser has to say which is which. */
const inexact = (text: string, path: string): string[] => (isYaml(path) ? inexactScalars(parseDocument(text, { uniqueKeys: false })) : inexactNumbers(text));

/** The target of a `$ref`: JSON, or YAML when the file name says so. */
function parseTarget(text: string, path: string): Parsed {
  const json = parseJson(text);
  if (json.ok || !isYaml(path)) return json;
  const y = parseSchemaYaml(text);
  return y.ok ? { ok: true, value: y.value, bigNumbers: inexactScalars(y.doc), odd: y.odd, short: y.short } : y;
}

/** A schema file, by its name: YAML, or else JSON. */
export function parseSchema(text: string, path: string): Parsed {
  if (!isYaml(path)) return parseJson(text);
  const y = parseSchemaYaml(text);
  if (!y.ok) return y;
  const json = asJson(y.value);
  return json.ok ? { ok: true, value: json.value, bigNumbers: inexactScalars(y.doc), odd: y.odd, short: y.short } : json;
}

/**
 * One file that was read and that is not plainly JSON, with all it holds, so that a change of either one shows. Nothing
 * for every other file.
 */
const oddness = (p: Parsed): string[] => (p.ok && p.odd.length > 0 ? [JSON.stringify([p.odd, cycleSafe(p.value)])] : []);

function cycleSafe(value: unknown): string {
  try {
    return canon(value);
  } catch {
    return 'goes round in a circle';
  }
}

/**
 * Can some key in this JSON or YAML be `$id` or `id`? It only saves the time to parse a file, and the parser decides. A key
 * has its letters in the text next to each other and as a word of their own, wherever that is, or there is a backslash.
 */
export const mayHaveId = (text: string): boolean => /\bid\b|\\/.test(text);

/** Files in a folder that the tool skips count only when there is no other. */
function shown(paths: string[]): string[] {
  const first = paths.filter((p) => !inSkippedDir(p));
  return first.length > 0 ? first : paths;
}

/** Reads `$ref` targets of one revision, and remembers the numbers in them that need an exact comparison. */
export class Targets implements Finder {
  private parsed = new Map<string, Parsed | undefined>();
  private ids: Map<string, string[]> | undefined;
  /** For a name that no file is known by: the files that have it somewhere else. */
  private hidden = new Map<string, string[]>();
  /** By roughUrl: the files that have it, as a name or as their path. */
  private rough = new Map<string, string[]>();
  /** The same for a relative `$id` of a whole file, as it is written. */
  private written = new Map<string, string[]>();
  /** By name: the files that have it for a reader who takes a relative `$id` at the top of a file for the whole name. */
  private wholes = new Map<string, string[]>();
  /** Files with more names than the tool looks at. */
  private crowded: string[] = [];
  private used = new Set<string>();
  /** What `content` answers. */
  private all: string | undefined;

  /**
   * `read` returns the text of a file, `list` the files that may have an `$id`, and `mark` something that changes
   * with a target that `read` cannot return, such as a submodule.
   */
  constructor(
    private read: (path: string) => string | undefined,
    private list: () => string[],
    private mark: (path: string) => string = () => '',
  ) {}

  private get(path: string): Parsed | undefined {
    if (!this.parsed.has(path)) {
      const text = this.read(path);
      this.parsed.set(path, text === undefined ? undefined : parseTarget(text, path));
    }
    return this.parsed.get(path);
  }

  resolve = (path: string): unknown => {
    const p = this.get(path);
    if (!p?.ok) return undefined;
    this.used.add(path);
    return p.value;
  };

  private index(): Map<string, string[]> {
    if (this.ids) return this.ids;
    this.ids = new Map();
    const put = (into: Map<string, string[]>, names: string[], path: string): void => {
      for (const name of new Set(names)) into.set(name, [...(into.get(name) ?? []), path]);
    };
    for (const path of this.list()) {
      put(this.rough, [roughUrl(fileUrl(path))], path);
      if (!mayHaveId(this.read(path) ?? '')) continue;
      const p = this.get(path);
      if (!p?.ok) continue;
      const { ids, hidden, top, whole, crowded } = idsOf(p.value, path);
      put(this.ids, ids, path);
      put(this.hidden, hidden, path);
      put(this.rough, [...ids, ...hidden].map(roughUrl), path);
      put(this.written, top.flatMap((id) => readings(addressOf(id)).map(roughUrl)), path);
      put(this.wholes, whole.filter((id) => id !== fileUrl(path)), path);
      if (crowded) this.crowded.push(path);
    }
    return this.ids;
  }

  claims = (uri: string): string[] => shown(this.index().get(uri) ?? this.hidden.get(uri) ?? []);

  tucked = (uri: string): string[] => {
    const claims = this.claims(uri);
    return shown(this.hidden.get(uri) ?? []).filter((path) => !claims.includes(path));
  };

  private contents(paths: string[]): string[] {
    return [...new Set(paths.map((p) => this.read(p) ?? ''))].sort();
  }

  find = (uri: string): string | undefined => {
    const paths = this.claims(uri);
    return this.contents(paths).length === 1 ? paths[0] : undefined;
  };

  whole = (uri: string): string[] => {
    this.index();
    return shown(this.wholes.get(uri) ?? []);
  };

  copies = (uri: string): string[] => {
    const paths = this.claims(uri);
    return this.contents(paths).length === 1 ? paths : [];
  };

  maybe = (ref: string, uri: string, path: string | undefined): string[] => {
    this.index();
    const rough = [uri, ...(path === undefined ? [] : [fileUrl(path)])].flatMap((u) => this.rough.get(roughUrl(u)) ?? []);
    const written = isUrl(ref) ? [] : readings(addressOf(ref)).flatMap((u) => this.written.get(roughUrl(u)) ?? []);
    return [...new Set([...shown([...rough, ...written]), ...this.crowded])];
  };

  stamp = (uri: string, path: string | undefined): string => {
    const paths = this.claims(uri);
    if (paths.length > 1) return JSON.stringify(this.contents(paths));
    if (path === undefined) return '';
    const p = this.get(path);
    return p ? (p.ok ? '' : (this.read(path) ?? '')) : this.mark(path);
  };

  content = (): string => {
    if (this.all === undefined) {
      const hash = createHash('sha256');
      for (const path of [...this.list()].sort()) hash.update(`${path}\0${this.read(path) ?? ''}\0`);
      this.all = hash.digest('hex');
    }
    return this.all;
  };

  /** Numbers JavaScript would round, and what is odd, in the files read since the last call. */
  take(): { bigNumbers: string[]; odd: string[]; short: Map<string, boolean> } {
    const read = [...this.used].map((path) => this.get(path) as Parsed);
    const short = new Map<string, boolean>();
    for (const path of this.used) {
      const p = this.get(path);
      if (p?.ok) for (const [key, plain] of p.short ?? []) short.set(JSON.stringify([path, key]), plain);
    }
    this.used.clear();
    return { bigNumbers: read.flatMap((p) => (p.ok ? p.bigNumbers : [])), odd: read.flatMap(oddness), short };
  }
}

function finish(changes: Change[], found: number, skipped: Report['skipped'], notes: string[]): Report {
  const rank = (c: Change): number => CLASS_ORDER.indexOf(c.class);
  const sorted = [...changes].sort((a, b) => rank(a) - rank(b) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const s = summarize(sorted);
  return { result: found === 0 && sorted.length === 0 ? 'no-files' : s.class, ...s, changes: sorted, checked: found - skipped.length, found, skipped, notes };
}

const ODD = 'This file, or one that its $ref leads to, is YAML with something that JSON cannot hold or that YAML readers take in different ways, such as a date without quotes, yes or no, a key that is not text, a tag or a merge key. The tool cannot judge what the change means to every reader.';

/** One JSON Schema file in two revisions, as text. */
function compareSchema(oldText: string, newText: string | undefined, opts: SchemaDiffOptions & { file: string; oldFile: string; label: string; old: Targets; now: Targets }): { changes: Change[]; skipped?: string } {
  if (newText === undefined) return { changes: diffSchemas({}, undefined, opts) };
  const o = parseSchema(oldText, opts.oldFile);
  const n = parseSchema(newText, opts.file);
  if (!o.ok || !n.ok) {
    const reason = !n.ok ? `could not be parsed: ${n.reason}` : `the old revision could not be parsed: ${o.ok ? '' : o.reason}`;
    if (oldText === newText) return { changes: [], skipped: `${reason} (the same in both revisions)` };
    return { changes: [change('JS902', opts.label, '', `${n.ok ? reason.replace(/^t/, 'T') : `This file ${reason}`}.`)], skipped: reason };
  }
  const changes = diffSchemas(o.value, n.value, opts);
  const [before, after] = [opts.old.take(), opts.now.take()];
  const sorted = (a: string[], b: string[]): string => JSON.stringify([...a, ...b].sort());
  if (sorted(o.bigNumbers, before.bigNumbers) !== sorted(n.bigNumbers, after.bigNumbers)) changes.push(change('JS900', opts.label, '', 'Numbers with more than 15 digits changed. The tool cannot compare them exactly.'));
  const [was, is] = [sorted(oddness(o), before.odd), sorted(oddness(n), after.odd)];
  // A key `y` or `n` that stays in its place and gains or loses its quotes.
  const gained = (was: Map<string, boolean> | undefined, is: Map<string, boolean> | undefined): boolean => [...(is ?? [])].some(([key, plain]) => (was?.get(key) ?? plain) !== plain);
  const requoted = gained(o.short, n.short) || gained(before.short, after.short);
  if (requoted || ((was !== '[]' || is !== '[]') && (was !== is || changes.length > 0))) {
    // A proof holds for one reading of the files, and there are several.
    return { changes: [...changes.filter((c) => c.class !== 'safe'), change('JS904', opts.label, '', ODD)] };
  }
  return { changes };
}

/** Top-level keys of dbt property files other than `models`. A file that has no other keys is no JSON Schema. */
const DBT_KEYS = new Set(['version', 'sources', 'seeds', 'snapshots', 'macros', 'exposures', 'metrics', 'semantic_models', 'analyses', 'groups', 'saved_queries', 'unit_tests']);

function topKeys(text: string): string[] {
  const y = parseSchemaYaml(text);
  return y.ok && isObj(y.value) ? Object.keys(y.value) : [];
}

/** Could this revision of a file have been a schema? Only what holds nothing but the keys of dbt files could not. */
function maySaySomething(text: string): boolean {
  const y = parseSchemaYaml(text);
  return !(y.ok && isObj(y.value) && Object.keys(y.value).every((k) => k === 'models' || DBT_KEYS.has(k)));
}

const onlyDbtKeys = (keys: string[]): boolean => keys.some((k) => k !== 'version') && keys.every((k) => DBT_KEYS.has(k));

const DRUPAL_PLACE = /(?:^|\/)config\/schema\/[^/]+\.schema\.yml$/;

/** Drupal modules describe their settings in files that have the name of a schema file: a list of types, each with a parent type. */
function isDrupalTypes(path: string, text: string): boolean {
  if (!DRUPAL_PLACE.test(path)) return false;
  const y = parseSchemaYaml(text);
  if (!y.ok || !isObj(y.value)) return false;
  const all = Object.entries(y.value);
  return all.length > 0 && all.every(([k, v]) => !LISTED.has(k) && isObj(v) && typeof v.type === 'string');
}

/** Does this file name a draft? One that cannot be parsed is judged on its text, with the escapes in it resolved. */
function saysSchema(text: string): boolean {
  const parsed = parseJson(text);
  if (parsed.ok) return /json-schema\.org/i.test(String(own(parsed.value, '$schema') ?? ''));
  return /"\$schema"\s*:\s*"[^"]*json-schema\.org/i.test(text.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))));
}

export function runCheck(opts: CheckOptions): Report {
  const ignoreKeywords = validateIgnoreKeywords(opts.ignoreKeywords);
  const git = new Git(opts.cwd);
  try {
    return checkRepo(git, { ...opts, ignoreKeywords });
  } finally {
    git.close();
  }
}

/** Files without an extension are searched for an `$id` when there are not too many of them, and not when they are big. */
const MAX_BARE = 2000;
const MAX_BARE_SIZE = 2 ** 20;

/** The names of schema files when no `--schemas` is given. */
const SCHEMA_NAME = /\.schema\.(json|ya?ml)$/;

const NO_WAY = 'it is a symbolic link that does not lead to a file in the repository';
const STRAYED = 'This file is a symbolic link that changed and that cannot be followed inside the repository, so it cannot be compared.';

function checkRepo(git: Git, opts: CheckOptions): Report {
  const schemaGlobs = (opts.schemas ?? []).map(globToRegExp);
  const dbtGlobs = (opts.dbt ?? []).map(globToRegExp);
  const inScope = (p: string): boolean => p.startsWith(git.prefix);
  const matches = (globs: RegExp[], p: string): boolean => inScope(p) && globs.some((g) => g.test(p.slice(git.prefix.length)));

  const base = git.commit(opts.base ?? git.defaultBase(), 'base');
  const headCommit = git.commit(opts.head ?? 'HEAD', 'head');
  const mergeBase = git.mergeBase(base, headCommit);
  const wanted = (p: string): boolean => /\.(json|ya?ml|sql|py)$/i.test(p) || matches(schemaGlobs, p) || matches(dbtGlobs, p);
  const headTree = opts.head === undefined ? git.workingTree(wanted) : headCommit;
  const oldRaw = git.tree(mergeBase);
  const newRaw = git.tree(headTree);
  const blobs = git.blobs([...oldRaw.values(), ...newRaw.values()].filter((e) => e.mode === '120000'));
  const content = (e: Entry): string => {
    let buf = blobs.get(e.oid);
    if (!buf) {
      buf = git.blobs([e]).get(e.oid) as Buffer;
      blobs.set(e.oid, buf);
    }
    return buf.toString('utf8');
  };
  const oldLinks = new Links(oldRaw, content);
  const newLinks = new Links(newRaw, content);
  const oldTree = oldLinks.view(wanted);
  const newTree = newLinks.view(wanted);
  const renames = git.renames(mergeBase, headTree, schemaGlobs.length + dbtGlobs.length > 0 ? [] : ['*.json', '*.yml', '*.yaml']);
  // A file moved into a folder the tool skips is gone as far as the tool can tell.
  for (const [from, to] of renames) if (inSkippedDir(to) || newTree.has(from)) renames.delete(from);

  const pairs: { old?: Seen; now?: Seen }[] = [];
  const arrivals = new Set(renames.values());
  for (const old of oldTree.values()) {
    const now = newTree.get(renames.get(old.path) ?? old.path);
    pairs.push(now ? { old, now } : { old });
  }
  for (const now of newTree.values()) if (!oldTree.has(now.path) && !arrivals.has(now.path)) pairs.push({ now });

  const isLink = (e: Entry | undefined): boolean => e?.mode === '120000';
  const isFile = (e: Entry): boolean => e.mode.startsWith('100');
  const namedSchema = (p: string): boolean => (schemaGlobs.length > 0 ? matches(schemaGlobs, p) : inScope(p) && SCHEMA_NAME.test(p));
  const maybeSchema = (e: Entry): boolean => e.mode !== '160000' && !inSkippedDir(e.path) && !isProjectFile(e.path) && (namedSchema(e.path) || (schemaGlobs.length === 0 && inScope(e.path) && e.path.endsWith('.json')));
  const sizes = git.sizes([...oldTree.values(), ...newTree.values()].filter((e) => isFile(e) && maybeSchema(e)));
  const tooBig = (e: Entry): boolean => maybeSchema(e) && !namedSchema(e.path) && (sizes.get(e.oid) ?? 0) > MAX_JSON;
  const maybeDbt = (e: Entry): boolean => !inSkippedDir(e.path) && !isProjectFile(e.path) && (dbtGlobs.length > 0 ? matches(dbtGlobs, e.path) : inScope(e.path) && isYaml(e.path));

  /** In the place where Strapi, ACF or Drupal keep their content models. */
  const maybeContent = (e: Entry): boolean => inScope(e.path) && !inSkippedDir(e.path) && contentPlace(e.path) !== undefined;
  // Unchanged files are read too: what they point to with $ref may have changed.
  const read = git.blobs(
    [...oldTree.values(), ...newTree.values()].filter((e) => isFile(e) && ((maybeSchema(e) && !tooBig(e)) || maybeDbt(e) || maybeContent(e) || (isProjectFile(e.path) && !inSkippedDir(e.path)))),
  );
  for (const [oid, buf] of read) blobs.set(oid, buf);
  const text = (e: Entry | undefined): string | undefined => (e && isFile(e) ? content(e) : undefined);

  const changes: Change[] = [];
  const skipped: Report['skipped'] = [];
  const notes: string[] = [];
  let found = 0;

  // Which files are dbt files
  const projects = new Set<string>();
  for (const e of [...oldTree.values(), ...newTree.values()]) if (isProjectFile(e.path) && !inSkippedDir(e.path)) projects.add(posix.dirname(e.path));
  const inProject = (p: string): boolean => {
    for (let d = posix.dirname(p); ; d = posix.dirname(d)) {
      if (projects.has(d)) return true;
      if (d === '.' || d === '/') return false;
    }
  };
  const maybeModels = (e: Entry | undefined): e is Entry => !!e && maybeDbt(e) && (dbtGlobs.length > 0 || inProject(e.path));
  const isDbt = (e: Entry | undefined): boolean => maybeModels(e) && describesModels(text(e));
  // JSON Schema
  const targets = (tree: Map<string, Entry>, links: Links): Targets => {
    return new Targets(
      (path) => text(links.file(path)),
      () => {
        const all = [...tree.values()].filter(isFile);
        const bare = all.filter((e) => !posix.basename(e.path).includes('.'));
        const list = all.filter((e) => /\.(json|ya?ml|jsonschema|schema)$/i.test(e.path) || matches(schemaGlobs, e.path));
        if (bare.length <= MAX_BARE) list.push(...bare);
        const size = git.sizes(list);
        const small = list.filter((e) => (size.get(e.oid) ?? 0) <= (posix.basename(e.path).includes('.') ? MAX_JSON : MAX_BARE_SIZE));
        for (const [oid, buf] of git.blobs(small.filter((e) => !blobs.has(e.oid)))) blobs.set(oid, buf);
        return small.map((e) => e.path);
      },
      (path) => links.mark(path),
    );
  };
  const oldTargets = targets(oldRaw, oldLinks);
  const newTargets = targets(newRaw, newLinks);
  const areSchemas = new Map<string, boolean>();
  const isSchema = (e: Entry | undefined): boolean => {
    if (!e || !maybeSchema(e)) return false;
    if (namedSchema(e.path)) return !(schemaGlobs.length === 0 && isFile(e) && isDrupalTypes(e.path, content(e)));
    const known = areSchemas.get(e.oid);
    if (known !== undefined) return known;
    const t = tooBig(e) ? undefined : text(e);
    const is = t !== undefined && saysSchema(t);
    areSchemas.set(e.oid, is);
    return is;
  };
  /** A link that cannot be followed leads somewhere else now, or to something else. */
  const strayed = (old: Seen | undefined, now: Seen | undefined): boolean =>
    !!old && !!now && (isLink(old) || isLink(now)) && (isLink(old) !== isLink(now) || old.oid !== now.oid || oldLinks.mark(old.path) !== newLinks.mark(now.path));
  /** Reached through a link to the same folder in both revisions, and looked at where it really is. */
  const seenElsewhere = (e: Seen | undefined): boolean => {
    if (!e?.via || !e.real || !maybeSchema({ ...e, path: e.real })) return false;
    const [a, b] = [oldLinks.walk(e.via.link), newLinks.walk(e.via.link)];
    return !!a && !!b && 'path' in a && 'path' in b && a.path === b.path;
  };
  const seenElsewhereAt = (e: Seen): boolean => {
    if (!e.via || !e.real || !maybeContent({ ...e, path: e.real })) return false;
    const [a, b] = [oldLinks.walk(e.via.link), newLinks.walk(e.via.link)];
    return !!a && !!b && 'path' in a && 'path' in b && a.path === b.path;
  };
  /** Under a dbt project, a file with nothing but the keys of dbt property files. */
  const isOtherDbt = (e: Entry | undefined): boolean => !!e && isFile(e) && isYaml(e.path) && inProject(e.path) && onlyDbtKeys(topKeys(content(e)));
  let unreadDbt = 0;
  let unfollowed = false;
  // Content models. They are compared together at the end: one change can be spread over several files.
  const [oldContent, newContent]: [Record<string, string>, Record<string, string>] = [{}, {}];
  const holdsContent = (e: Entry | undefined): boolean => !!e && maybeContent(e) && (isLink(e) || (isFile(e) && isContent(e.path, content(e))));
  for (const { old, now } of pairs) {
    const label = (now ?? old)?.path as string;
    const viaFolder = [old, now].every((e) => !e || seenElsewhereAt(e)) && (!old || !now || old.real === now.real);
    if (!viaFolder && (holdsContent(old) || holdsContent(now))) {
      // A file that is also a JSON Schema or a dbt file is counted and compared as that too.
      const also = [old, now].some((e) => isSchema(e) || isDbt(e));
      if (!also) found++;
      if (isLink(old) || isLink(now)) {
        unfollowed = true;
        skipped.push({ file: label, reason: NO_WAY });
        if (!old || !now || strayed(old, now)) changes.push(change('CM902', label, '', STRAYED));
      } else {
        for (const [e, into] of [[old, oldContent], [now, newContent]] as const) if (e && maybeContent(e) && isFile(e)) into[e.path] = content(e);
        if (!also && [old, now].some((e) => e && maybeContent(e) && isFile(e) && unreadable(e.path, content(e)))) skipped.push({ file: label, reason: 'could not be read as a content model' });
      }
      if (!also) continue;
    }
    if (isDbt(old) || isDbt(now)) {
      // dbt files stay dbt files. One that was or becomes a JSON Schema is not compared as either.
      const schema = [old, now].find((e) => e && !isDbt(e) && isSchema(e) && isFile(e) && maySaySomething(content(e)));
      if (schema && old && now) changes.push(change('JS904', label, '', 'This file is a JSON Schema in one revision and a dbt file in the other, so it cannot be compared.'));
      // A schema file that becomes a dbt file in another place is gone for whoever read it.
      continue;
    }
    if ([old, now].some((e) => e && maybeSchema(e)) && [old, now].every((e) => !e || isOtherDbt(e))) {
      // Not counted as found: a run that looked at nothing else has to say `no-files`, not `safe`.
      if (old?.oid !== now?.oid) unreadDbt++;
      continue;
    }
    if ([old, now].every((e) => !e || seenElsewhere(e)) && (!old || !now || old.real === now.real)) continue;
    if (!isSchema(old) && !isSchema(now)) {
      if ([old, now].some((e) => e && maybeSchema(e)) && strayed(old, now)) {
        found++;
        skipped.push({ file: label, reason: NO_WAY });
        changes.push(change('JS902', label, '', STRAYED));
        continue;
      }
      if ([old, now].some((e) => e && tooBig(e))) {
        found++;
        skipped.push({ file: label, reason: 'larger than 20 MB and not named *.schema.json' });
      }
      continue;
    }
    found++;
    if (isLink(old) || isLink(now)) {
      skipped.push({ file: label, reason: NO_WAY });
      if (strayed(old, now)) changes.push(change('JS902', label, '', STRAYED));
      else if (!now) changes.push(...diffSchemas({}, undefined, { file: label }));
      continue;
    }
    if (old && now && old.path !== now.path) changes.push(change('JS021', label, '', `The schema file moved here from ${old.path}. Anyone who reads it by its path has to follow.`));
    if (!old) {
      const parsed = parseSchema(text(now) ?? '', now?.path as string);
      if (!parsed.ok) {
        skipped.push({ file: label, reason: `could not be parsed: ${parsed.reason}` });
        changes.push(change('JS902', label, '', `This file could not be parsed: ${parsed.reason}.`));
      }
      continue;
    }
    const compare = (oldFile: string, file: string): ReturnType<typeof compareSchema> => compareSchema(text(old) ?? '', text(now), { file, oldFile, label, old: oldTargets, now: newTargets, ignoreKeywords: opts.ignoreKeywords });
    const r = compare(old.path, now?.path ?? old.path);
    changes.push(...r.changes);
    // Some readers look up a relative $ref next to the link, others next to the file it leads to.
    if (now && (old.real ?? now.real) !== undefined) {
      const said = new Set(r.changes.map((c) => JSON.stringify(c)));
      changes.push(...compare(old.real ?? old.path, now.real ?? now.path).changes.filter((c) => !said.has(JSON.stringify(c))));
    }
    if (r.skipped) skipped.push({ file: label, reason: r.skipped });
  }

  changes.push(...diffContent(oldContent, newContent, { numbers: inexact, unfollowed }));

  // dbt
  /** A dbt_project.yml in the current folder, below it, or above it. */
  const governs = (p: string): boolean => inScope(p) || git.prefix.startsWith(posix.dirname(p) === '.' ? '' : `${posix.dirname(p)}/`);
  const oldFiles: [string, string][] = [];
  const newFiles: [string, string][] = [];
  const rootOf = (p: string): string => {
    let d = posix.dirname(p);
    while (d !== '.' && d !== '/' && !projects.has(d)) d = posix.dirname(d);
    return d;
  };
  /** YAML that a link in the same project leads to. It is read once, at the link. */
  const linked = (tree: Map<string, Seen>): ((e: Seen) => boolean) => {
    const first = new Map<string, string>();
    const key = (e: Seen): string => JSON.stringify([rootOf(e.path), e.real ?? e.path]);
    for (const e of tree.values()) if (e.real !== undefined && maybeModels(e) && !first.has(key(e))) first.set(key(e), e.path);
    return (e) => (first.get(key(e)) ?? e.path) !== e.path;
  };
  const doubles = new Map([[oldFiles, linked(oldTree)], [newFiles, linked(newTree)]]);
  let described = 0;
  for (const { old, now } of pairs) {
    const label = (now ?? old)?.path as string;
    const sides = [[old, oldFiles], [now, newFiles]] as const;
    for (const [e, into] of sides) {
      if (!e || inSkippedDir(e.path)) continue;
      if (/\.(sql|py)$/i.test(e.path)) into.push([e.path, '']);
      else if (isProjectFile(e.path)) into.push([e.path, text(e) ?? '']);
    }
    if (isProjectFile(label) && !inSkippedDir(label) && governs(label)) {
      found++;
      described++;
      if (strayed(old, now)) changes.push(change('DBT902', label, '', STRAYED));
      if (isLink(old) || isLink(now)) skipped.push({ file: label, reason: NO_WAY });
      else if ([old, now].some((e) => e && !parseYaml(text(e) ?? '').ok)) skipped.push({ file: label, reason: 'could not be parsed as YAML' });
      continue;
    }
    if (!isDbt(old) && !isDbt(now)) {
      const link = [old, now].some((e) => maybeModels(e) && isLink(e));
      if (link || (dbtGlobs.length > 0 && (maybeModels(old) || maybeModels(now)))) {
        found++;
        skipped.push({ file: label, reason: link ? NO_WAY : 'it has no top-level models:' });
        if (strayed(old, now)) changes.push(change('DBT902', label, '', STRAYED));
      }
      continue;
    }
    found++;
    if (isLink(old) || isLink(now)) {
      skipped.push({ file: label, reason: NO_WAY });
      changes.push(change('DBT902', label, '', STRAYED));
      continue;
    }
    for (const [e, into] of sides) if (e && !doubles.get(into)?.(e)) into.push([e.path, text(e) ?? '']);
    if ([old, now].some((e) => e && !parseYaml(text(e) ?? '').ok)) skipped.push({ file: label, reason: 'could not be parsed as YAML' });
  }
  changes.push(...diffDbt(Object.fromEntries(oldFiles), Object.fromEntries(newFiles)).filter((c) => !isProjectFile(c.file) || governs(c.file)));

  const ignored = [...newTree.keys()].filter((p) => inSkippedDir(p) && inScope(p) && SCHEMA_NAME.test(p)).length;
  if (ignored > 0) notes.push(`Not looked at: ${ignored} schema file(s) (*.schema.json, *.schema.yaml, *.schema.yml) inside node_modules, target, dbt_packages or dist.`);
  if (opts.ignoreKeywords && opts.ignoreKeywords.length > 0) notes.push(ignoredNote([...opts.ignoreKeywords]));
  if (unreadDbt > 0) notes.push(`Not looked at: ${unreadDbt} changed dbt property file(s) without models: that have the name of a schema file.`);
  if (described > 0 && described === found) notes.push('No JSON Schema or dbt model files were found, only dbt_project.yml.');
  if (git.treeId(mergeBase) === git.treeId(headTree)) notes.push('The base and the head have the same content, so there was nothing to compare.');
  return finish(changes, found, skipped, notes);
}

/** Two files on disk, outside git. */
export function runDiff(oldPath: string, newPath: string, cwd: string, ignoreKeywords?: readonly string[]): Report {
  const validated = validateIgnoreKeywords(ignoreKeywords);
  const load = (p: string): string => {
    try {
      return readFileSync(resolve(cwd, p), 'utf8');
    } catch {
      throw new UserError(`Cannot read ${JSON.stringify(p)}.`);
    }
  };
  const fromDisk = (path: string): string | undefined => {
    try {
      return isAbsolute(path) ? readFileSync(path, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  };
  /** Files next to the schema can be found by their `$id`. */
  const beside = (file: string): Targets =>
    new Targets(fromDisk, () => {
      const dir = posix.dirname(file);
      return readdirSync(dir).filter((f) => /\.(json|ya?ml|jsonschema|schema)$/i.test(f)).map((f) => posix.join(dir, f));
    });
  const abs = (p: string): string => resolve(cwd, p).split(sep).join('/');
  const r = compareSchema(load(oldPath), load(newPath), { file: abs(newPath), oldFile: abs(oldPath), label: newPath, old: beside(abs(oldPath)), now: beside(abs(newPath)), ignoreKeywords: validated });
  return finish(r.changes, 1, r.skipped ? [{ file: newPath, reason: r.skipped }] : [], validated.length > 0 ? [ignoredNote(validated)] : []);
}

export function exitCode(r: Report, strict: boolean): 0 | 1 | 2 {
  if ((r.counts.breaking ?? 0) > 0 || (strict && (r.counts.warning ?? 0) > 0)) return 1;
  return (r.counts.unknown ?? 0) > 0 ? 2 : 0;
}
