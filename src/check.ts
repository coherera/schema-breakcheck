import { readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, posix, resolve, sep } from 'node:path';
import { parseDocument } from 'yaml';
import { describesModels, diffDbt, isProjectFile, isYaml, parseYaml } from './dbt.js';
import { Git, UserError, type Entry } from './git.js';
import { diffSchemas, idsOf, type Finder, type SchemaDiffOptions } from './json-schema.js';
import { change, CLASS_ORDER, summarize, type Change, type Summary } from './types.js';
import { globToRegExp, inSkippedDir, own } from './util.js';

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
}

const MAX_JSON = 20 * 1024 * 1024;

type Parsed = { ok: true; value: unknown; bigNumbers: string[] } | { ok: false; reason: string };

export function parseJson(text: string): Parsed {
  try {
    const value: unknown = JSON.parse(text.replace(/^\ufeff/, ''));
    return { ok: true, value, bigNumbers: inexactNumbers(text) };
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

/** The target of a `$ref`: JSON, or YAML when the file name says so. */
function parseTarget(text: string, path: string): Parsed {
  const json = parseJson(text);
  if (json.ok || !isYaml(path)) return json;
  try {
    const doc = parseDocument(text, { merge: true, prettyErrors: false });
    if (doc.errors.length > 0) return { ok: false, reason: 'not valid YAML' };
    return { ok: true, value: doc.toJS({ maxAliasCount: 100 }) as unknown, bigNumbers: inexactNumbers(text) };
  } catch {
    return { ok: false, reason: 'not valid YAML' };
  }
}

/** Reads `$ref` targets of one revision, and remembers the numbers in them that need an exact comparison. */
class Targets implements Finder {
  private parsed = new Map<string, Parsed | undefined>();
  private ids: Map<string, string[]> | undefined;
  private used = new Set<string>();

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

  private claims(uri: string): string[] {
    if (!this.ids) {
      this.ids = new Map();
      for (const path of this.list()) {
        if (!/\bid["']?\s*:/.test(this.read(path) ?? '')) continue;
        const p = this.get(path);
        if (p?.ok) for (const id of new Set(idsOf(p.value, path))) this.ids.set(id, [...(this.ids.get(id) ?? []), path]);
      }
    }
    const all = this.ids.get(uri) ?? [];
    const first = all.filter((p) => !inSkippedDir(p));
    return first.length > 0 ? first : all;
  }

  private contents(paths: string[]): string[] {
    return [...new Set(paths.map((p) => this.read(p) ?? ''))].sort();
  }

  find = (uri: string): string | undefined => {
    const paths = this.claims(uri);
    return this.contents(paths).length === 1 ? paths[0] : undefined;
  };

  stamp = (uri: string, path: string | undefined): string => {
    const paths = this.claims(uri);
    if (paths.length > 1) return JSON.stringify(this.contents(paths));
    if (path === undefined) return '';
    const p = this.get(path);
    return p ? (p.ok ? '' : (this.read(path) ?? '')) : this.mark(path);
  };

  /** Numbers JavaScript would round, in the files read since the last call. */
  takeBigNumbers(): string[] {
    const out = [...this.used].flatMap((path) => {
      const p = this.get(path);
      return p?.ok ? p.bigNumbers : [];
    });
    this.used.clear();
    return out;
  }
}

function finish(changes: Change[], found: number, skipped: Report['skipped'], notes: string[]): Report {
  const rank = (c: Change): number => CLASS_ORDER.indexOf(c.class);
  const sorted = [...changes].sort((a, b) => rank(a) - rank(b) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const s = summarize(sorted);
  return { result: found === 0 && sorted.length === 0 ? 'no-files' : s.class, ...s, changes: sorted, checked: found - skipped.length, found, skipped, notes };
}

/** One JSON Schema file in two revisions, as text. */
function compareSchema(oldText: string, newText: string | undefined, opts: SchemaDiffOptions & { label: string; old: Targets; now: Targets }): { changes: Change[]; skipped?: string } {
  const o = parseJson(oldText);
  if (newText === undefined) return { changes: diffSchemas({}, undefined, opts) };
  const n = parseJson(newText);
  if (!o.ok || !n.ok) {
    const reason = !n.ok ? `could not be parsed: ${n.reason}` : `the old revision could not be parsed: ${o.ok ? '' : o.reason}`;
    if (oldText === newText) return { changes: [], skipped: `${reason} (the same in both revisions)` };
    return { changes: [change('JS902', opts.label, '', `${n.ok ? reason.replace(/^t/, 'T') : `This file ${reason}`}.`)], skipped: reason };
  }
  const changes = diffSchemas(o.value, n.value, opts);
  const big = (p: string[], t: Targets): string => [...p, ...t.takeBigNumbers()].sort().join(' ');
  if (big(o.bigNumbers, opts.old) !== big(n.bigNumbers, opts.now)) changes.push(change('JS900', opts.label, '', 'Numbers with more than 15 digits changed. The tool cannot compare them exactly.'));
  return { changes };
}

export function runCheck(opts: CheckOptions): Report {
  const git = new Git(opts.cwd);
  try {
    return checkRepo(git, opts);
  } finally {
    git.close();
  }
}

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
  const oldTree = git.tree(mergeBase);
  const newTree = git.tree(headTree);
  const renames = git.renames(mergeBase, headTree, schemaGlobs.length + dbtGlobs.length > 0 ? [] : ['*.json', '*.yml', '*.yaml']);
  // A file moved into a folder the tool skips is gone as far as the tool can tell.
  for (const [from, to] of renames) if (inSkippedDir(to)) renames.delete(from);

  const pairs: { old?: Entry; now?: Entry }[] = [];
  const arrivals = new Set(renames.values());
  for (const old of oldTree.values()) {
    const now = newTree.get(renames.get(old.path) ?? old.path);
    pairs.push(now ? { old, now } : { old });
  }
  for (const now of newTree.values()) if (!oldTree.has(now.path) && !arrivals.has(now.path)) pairs.push({ now });

  const isLink = (e: Entry | undefined): boolean => e?.mode === '120000';
  const isFile = (e: Entry): boolean => e.mode.startsWith('100');
  const namedSchema = (p: string): boolean => (schemaGlobs.length > 0 ? matches(schemaGlobs, p) : inScope(p) && p.endsWith('.schema.json'));
  const maybeSchema = (e: Entry): boolean => e.mode !== '160000' && !inSkippedDir(e.path) && (namedSchema(e.path) || (schemaGlobs.length === 0 && inScope(e.path) && e.path.endsWith('.json')));
  const sizes = git.sizes([...oldTree.values(), ...newTree.values()].filter((e) => isFile(e) && maybeSchema(e)));
  const tooBig = (e: Entry): boolean => maybeSchema(e) && !namedSchema(e.path) && (sizes.get(e.oid) ?? 0) > MAX_JSON;
  const maybeDbt = (e: Entry): boolean => !inSkippedDir(e.path) && !isProjectFile(e.path) && (dbtGlobs.length > 0 ? matches(dbtGlobs, e.path) : inScope(e.path) && isYaml(e.path));

  // Unchanged files are read too: what they point to with $ref may have changed.
  const blobs = git.blobs(
    [...oldTree.values(), ...newTree.values()].filter((e) => isFile(e) && ((maybeSchema(e) && !tooBig(e)) || maybeDbt(e) || (isProjectFile(e.path) && !inSkippedDir(e.path)))),
  );
  const text = (e: Entry | undefined): string | undefined => {
    if (!e || !isFile(e)) return undefined;
    return content(e);
  };
  const content = (e: Entry): string => {
    let buf = blobs.get(e.oid);
    if (!buf) {
      buf = git.blobs([e]).get(e.oid) as Buffer;
      blobs.set(e.oid, buf);
    }
    return buf.toString('utf8');
  };

  const changes: Change[] = [];
  const skipped: Report['skipped'] = [];
  const notes: string[] = [];
  let found = 0;

  // JSON Schema
  const targets = (tree: Map<string, Entry>): Targets => {
    const links = [...tree.values()].filter((e) => !isFile(e));
    /** The entry at a path, following symbolic links that stay in the repository. A submodule is returned for any path inside it. */
    const at = (path: string): Entry | undefined => {
      let p = path;
      for (let hops = 0; hops < 20; hops++) {
        const through = links.find((e) => p === e.path || p.startsWith(`${e.path}/`));
        if (!through) return tree.get(p);
        if (!isLink(through)) return through;
        p = posix.normalize(posix.join(posix.dirname(through.path), content(through), p.slice(through.path.length)));
        if (p.startsWith('../') || content(through).startsWith('/')) return through;
      }
      return undefined;
    };
    return new Targets(
      (path) => text(at(path)),
      () => {
        const list = [...tree.values()].filter((e) => isFile(e) && (/\.(json|ya?ml|jsonschema|schema)$/i.test(e.path) || matches(schemaGlobs, e.path)));
        const size = git.sizes(list);
        const small = list.filter((e) => (size.get(e.oid) ?? 0) <= MAX_JSON);
        for (const [oid, buf] of git.blobs(small.filter((e) => !blobs.has(e.oid)))) blobs.set(oid, buf);
        return small.map((e) => e.path);
      },
      (path) => at(path)?.oid ?? '',
    );
  };
  const oldTargets = targets(oldTree);
  const newTargets = targets(newTree);
  const isSchema = (e: Entry | undefined): boolean => {
    if (!e || !maybeSchema(e)) return false;
    if (namedSchema(e.path)) return true;
    const t = tooBig(e) ? undefined : text(e);
    if (!t?.includes('json-schema.org')) return false;
    const parsed = parseJson(t);
    return parsed.ok ? String(own(parsed.value, '$schema') ?? '').includes('json-schema.org') : /"\$schema"\s*:\s*"[^"]*json-schema\.org/.test(t);
  };
  for (const { old, now } of pairs) {
    const label = (now ?? old)?.path as string;
    if (!isSchema(old) && !isSchema(now)) {
      if ([old, now].some((e) => e && tooBig(e))) {
        found++;
        skipped.push({ file: label, reason: 'larger than 20 MB and not named *.schema.json' });
      }
      continue;
    }
    found++;
    if (isLink(old) || isLink(now)) {
      skipped.push({ file: label, reason: 'it is a symbolic link' });
      if (old && now && isLink(old) !== isLink(now)) changes.push(change('JS902', label, '', 'This file is a symbolic link in one of the revisions, so it cannot be compared.'));
      else if (!now) changes.push(...diffSchemas({}, undefined, { file: label }));
      continue;
    }
    if (old && now && old.path !== now.path) changes.push(change('JS021', label, '', `The schema file moved here from ${old.path}. Anyone who reads it by its path has to follow.`));
    if (!old) {
      const parsed = parseJson(text(now) ?? '');
      if (!parsed.ok) {
        skipped.push({ file: label, reason: `could not be parsed: ${parsed.reason}` });
        changes.push(change('JS902', label, '', `This file could not be parsed: ${parsed.reason}.`));
      }
      continue;
    }
    const r = compareSchema(text(old) ?? '', text(now), { file: now?.path ?? old.path, oldFile: old.path, label, old: oldTargets, now: newTargets });
    changes.push(...r.changes);
    if (r.skipped) skipped.push({ file: label, reason: r.skipped });
  }

  // dbt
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
  /** A dbt_project.yml in the current folder, below it, or above it. */
  const governs = (p: string): boolean => inScope(p) || git.prefix.startsWith(posix.dirname(p) === '.' ? '' : `${posix.dirname(p)}/`);
  const oldFiles: [string, string][] = [];
  const newFiles: [string, string][] = [];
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
      if ([old, now].some((e) => e && !parseYaml(text(e) ?? '').ok)) skipped.push({ file: label, reason: 'could not be parsed as YAML' });
      continue;
    }
    if (!isDbt(old) && !isDbt(now)) {
      const link = [old, now].some((e) => maybeModels(e) && isLink(e));
      if (link || (dbtGlobs.length > 0 && (maybeModels(old) || maybeModels(now)))) {
        found++;
        skipped.push({ file: label, reason: link ? 'it is a symbolic link' : 'it has no top-level models:' });
      }
      continue;
    }
    found++;
    if (isLink(old) || isLink(now)) {
      skipped.push({ file: label, reason: 'it is a symbolic link in one of the revisions' });
      changes.push(change('DBT902', label, '', 'This file is a symbolic link in one of the revisions, so it cannot be compared.'));
      continue;
    }
    for (const [e, into] of sides) if (e) into.push([e.path, text(e) ?? '']);
    if ([old, now].some((e) => e && !parseYaml(text(e) ?? '').ok)) skipped.push({ file: label, reason: 'could not be parsed as YAML' });
  }
  changes.push(...diffDbt(Object.fromEntries(oldFiles), Object.fromEntries(newFiles)).filter((c) => !isProjectFile(c.file) || governs(c.file)));

  const ignored = [...newTree.keys()].filter((p) => inSkippedDir(p) && inScope(p) && p.endsWith('.schema.json')).length;
  if (ignored > 0) notes.push(`Not looked at: ${ignored} *.schema.json file(s) inside node_modules, target, dbt_packages or dist.`);
  if (git.treeId(mergeBase) === git.treeId(headTree)) notes.push('The base and the head have the same content, so there was nothing to compare.');
  return finish(changes, found, skipped, notes);
}

/** Two files on disk, outside git. */
export function runDiff(oldPath: string, newPath: string, cwd: string): Report {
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
  const r = compareSchema(load(oldPath), load(newPath), { file: abs(newPath), oldFile: abs(oldPath), label: newPath, old: beside(abs(oldPath)), now: beside(abs(newPath)) });
  return finish(r.changes, 1, r.skipped ? [{ file: newPath, reason: r.skipped }] : [], []);
}

export function exitCode(r: Report, strict: boolean): 0 | 1 | 2 {
  if ((r.counts.breaking ?? 0) > 0 || (strict && (r.counts.warning ?? 0) > 0)) return 1;
  return (r.counts.unknown ?? 0) > 0 ? 2 : 0;
}
