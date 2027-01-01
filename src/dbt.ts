import { posix } from 'node:path';
import { parseDocument } from 'yaml';
import { change, RULES, type Change } from './types.js';
import { canon, clip, inSkippedDir, isObj, own, ptr, show, showList, type Obj } from './util.js';

export type YamlResult = { ok: true; value: unknown } | { ok: false; reason: string };

/** YAML 1.2 plus merge keys, so `yes`, `y` and `on` stay distinct strings. Repeated keys: the last one wins, as in dbt. */
export function parseYaml(text: string): YamlResult {
  try {
    const doc = parseDocument(text, { merge: true, uniqueKeys: false, intAsBigInt: true, prettyErrors: false });
    const err = doc.errors[0];
    if (err) return { ok: false, reason: err.message };
    return { ok: true, value: doc.toJS({ maxAliasCount: 100 }) };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export function isYaml(path: string): boolean {
  return /\.ya?ml$/i.test(path);
}

export function isProjectFile(path: string): boolean {
  return /^dbt_project\.ya?ml$/.test(posix.basename(path));
}

/**
 * Why a change to a dbt model is safe for the people who query it. Every safe dbt answer names one of these, and what has
 * none of them is unknown. docs/RULES.md says what each one means.
 */
type Proof = 'documentation' | 'new name' | 'stricter check' | 'same type' | 'same relation' | 'more access';

/** Does this YAML describe models? A file that cannot be parsed is judged on its text. */
export function describesModels(text: string | undefined): boolean {
  // A key can only be written without its letters by an escape. This saves the time to parse all other YAML.
  if (text === undefined || !/models|\\/.test(text)) return false;
  const y = parseYaml(text);
  return y.ok ? own(y.value, 'models') !== undefined : /^\s*(["']?)models\1\s*:/m.test(text);
}

interface Model {
  name: string;
  root: string;
  file: string;
  def: Obj;
}
interface Side {
  models: Map<string, Model>;
  duplicates: Map<string, Model[]>;
  broken: Map<string, string>;
  roots: Set<string>;
  projects: Map<string, { file: string; text: string; value: YamlResult }>;
  /** Is there a model file with one of these names? Without a root, in any project. */
  hasFile: (stems: string[], root: string | undefined) => boolean;
  /** Paths of the .sql and .py files. */
  code: string[];
}

/** `model-paths` of a project, with the default and the old name of the setting. */
function modelPaths(project: unknown): unknown {
  return own(project, 'model-paths') ?? own(project, 'source-paths') ?? ['models'];
}

/** Names of the model files of each project: only what lies under its model paths, never any script with the same name. */
function modelFiles(paths: string[], projects: Side['projects']): Side['hasFile'] {
  const code = paths.filter((p) => /\.(sql|py)$/i.test(p));
  const stem = (p: string): string => posix.basename(p).replace(/\.(sql|py)$/i, '');
  const byRoot = new Map<string, Set<string>>();
  const owned = new Set<string>();
  for (const [root, project] of projects) {
    const stated = project.value.ok ? modelPaths(project.value.value) : undefined;
    const list = [stated].flat();
    // Paths that cannot be read as text could be anywhere in the project.
    const dirs = list.every((d) => typeof d === 'string' && !isJinja(d)) ? (list as string[]) : ['.'];
    const prefixes = dirs.map((d) => posix.join(root, d, '/')).map((d) => (d === './' ? '' : d));
    const mine = code.filter((p) => prefixes.some((d) => p.startsWith(d)));
    byRoot.set(root, new Set(mine.map(stem)));
    for (const p of code) if (root === '' || p.startsWith(`${root}/`)) owned.add(p);
  }
  // Files without a dbt_project.yml above them: the default folder name is all there is to go by.
  const loose = new Set(code.filter((p) => !owned.has(p) && posix.dirname(p).split('/').includes('models')).map(stem));
  return (stems, root) => {
    const sets = root === undefined ? [...byRoot.values(), loose] : [byRoot.get(root) ?? loose];
    return stems.some((s) => sets.some((set) => set.has(s)));
  };
}

/** File names that hold a model: one group for each version, and one when there are no versions. */
function fileGroups(name: string, def: Obj): Map<string, string[]> {
  const versions = own(def, 'versions');
  if (!Array.isArray(versions) || versions.length === 0) return new Map([['', [name]]]);
  const ids = versions.map((v) => String(own(v, 'v')));
  const stated = own(def, 'latest_version');
  const latest = filled(stated) ? String(stated) : [...ids].sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : 1)).pop();
  return new Map(
    versions.map((v, i) => {
      const id = ids[i] as string;
      const definedIn = own(v, 'defined_in');
      if (typeof definedIn === 'string') return [id, [definedIn.replace(/\.(sql|py)$/i, '')]];
      return [id, id === latest ? [`${name}_v${id}`, name] : [`${name}_v${id}`]];
    }),
  );
}

function read(files: Record<string, string>): Side {
  const paths = Object.keys(files).filter((p) => !inSkippedDir(p));
  const dir = (p: string): string => (posix.dirname(p) === '.' ? '' : posix.dirname(p));
  const projects: Side['projects'] = new Map(paths.filter(isProjectFile).map((p) => [dir(p), { file: p, text: files[p] as string, value: parseYaml(files[p] as string) }]));
  const roots = new Set(projects.keys());
  const rootOf = (p: string): string => {
    for (let d = dir(p); ; d = dir(d)) {
      if (roots.has(d) || d === '' || d === '/') return d;
    }
  };
  const code = paths.filter((p) => /\.(sql|py)$/i.test(p));
  const side: Side = { code, models: new Map(), duplicates: new Map(), broken: new Map(), roots, projects, hasFile: modelFiles(paths, projects) };
  for (const path of paths) {
    const root = rootOf(path);
    if (!isYaml(path) || isProjectFile(path)) continue;
    const y = parseYaml(files[path] as string);
    if (!y.ok) {
      side.broken.set(path, y.reason);
      continue;
    }
    const models = own(y.value, 'models');
    if (models === undefined || models === null) continue;
    if (!Array.isArray(models)) {
      side.broken.set(path, '`models` is not a list');
      continue;
    }
    for (const def of models) {
      const raw = own(def, 'name');
      if (!isObj(def) || (typeof raw !== 'string' && typeof raw !== 'bigint' && typeof raw !== 'number')) {
        side.broken.set(path, 'an entry under `models` has no name');
        continue;
      }
      const model: Model = { name: String(raw), root, file: path, def };
      const key = `${root}\u0000${model.name}`;
      const first = side.models.get(key);
      if (first) side.duplicates.set(key, [...(side.duplicates.get(key) ?? [first]), model]);
      else side.models.set(key, model);
    }
  }
  return side;
}

/** Both sides are maps from a file path to its text. Anything else is refused: no finding would read as `safe`. */
export function diffDbt(oldFiles: Record<string, string>, newFiles: Record<string, string>): Change[] {
  for (const files of [oldFiles, newFiles] as unknown[]) {
    if (typeof files !== 'object' || files === null || Array.isArray(files)) throw new TypeError('diffDbt takes two objects that map a file path to the text of that file.');
  }
  const old = read(oldFiles);
  const now = read(newFiles);
  const out: Change[] = [];

  // Files that cannot be read. Broken in the same way in both revisions is not a change, also after a rename.
  const texts = (s: Side, files: Record<string, string>): Set<string> => new Set([...s.broken.keys()].map((p) => files[p] as string));
  const [oldTexts, newTexts] = [texts(old, oldFiles), texts(now, newFiles)];
  const badNow = [...now.broken].filter(([p]) => !oldTexts.has(newFiles[p] as string));
  const badOld = [...old.broken].filter(([p]) => !newTexts.has(oldFiles[p] as string) && !now.broken.has(p));
  for (const [p, why] of badNow) out.push(change('DBT902', p, '', `This YAML cannot be read: ${why}.`));
  for (const [p, why] of badOld) out.push(change('DBT902', p, '', `The old revision of this YAML cannot be read: ${why}.`));

  diffProjects(old, now, out);

  const matched = new Set<string>();
  for (const [key, was] of old.models) {
    const here = old.roots.size === 0 && now.roots.size === 0 ? true : now.roots.has(was.root);
    let nextKey: string | undefined = now.models.has(key) ? key : undefined;
    if (nextKey === undefined && !here) {
      // The project folder itself moved.
      const moved = [...now.models].filter(([k, m]) => m.name === was.name && !old.models.has(k));
      if (moved.length === 1) nextKey = moved[0]?.[0];
    }
    if (nextKey !== undefined) {
      matched.add(nextKey);
      const next = now.models.get(nextKey) as Model;
      if (fileGone(was, next, old, now)) {
        out.push(change('DBT001', next.file, ptr('models', was.name), `The .sql or .py file of model ${show(was.name)} was removed. Its YAML is still there.`));
        continue;
      }
      const moved = otherFolder(was, next, old, now);
      if (moved.length > 0) out.push(change('DBT019', next.file, ptr('models', was.name), `The file of model ${show(was.name)} moved to a folder that gets other settings from dbt_project.yml: ${moved.map((k) => clip(k, 100)).join(', ')}. The tool does not work out what they do to this model.`));
      const [da, db] = [old.duplicates.get(key), now.duplicates.get(nextKey)];
      if (da || db) {
        if (canon((da ?? [was]).map((m) => m.def)) !== canon((db ?? [next]).map((m) => m.def))) {
          out.push(change('DBT902', next.file, ptr('models', was.name), `Model ${show(was.name)} is described more than once, so its changes cannot be judged.`));
        }
      } else diffModel(was, next, out, projectSays(was, next, old, now));
      continue;
    }
    if (now.broken.has(was.file) && newFiles[was.file] !== undefined) continue; // already reported as DBT902
    const versions = own(was.def, 'versions');
    const remains = now.hasFile([was.name, ...[...fileGroups(was.name, was.def).values()].flat()], here ? was.root : undefined);
    const at = ptr('models', was.name);
    if (remains) out.push(change('DBT002', was.file, at, `Model ${show(was.name)} is no longer described in YAML; its file is still there.`));
    else out.push(change('DBT001', was.file, at, `Model ${show(was.name)} was removed, and no .sql or .py file with its name remains.`));
    if (remains && versions !== undefined) out.push(change('DBT900', was.file, `${at}/versions`, `The versions of model ${show(was.name)} are no longer described.`));
  }
  for (const [key, m] of now.models) {
    if (matched.has(key)) continue;
    const at = ptr('models', m.name);
    // A model that had a file but no YAML was there before: what the YAML says now is a change to it.
    if (!old.hasFile([...fileGroups(m.name, m.def).values()].flat(), old.roots.has(m.root) ? m.root : undefined)) {
      out.push(change('DBT011', m.file, at, `Model ${show(m.name)} was added.`, 'new name'));
      continue;
    }
    out.push(change('DBT011', m.file, at, `Model ${show(m.name)} is now described in YAML; its file was there before.`, 'documentation'));
    if (now.duplicates.has(key)) out.push(change('DBT902', m.file, at, `Model ${show(m.name)} is described more than once, so its changes cannot be judged.`));
    else diffModel({ ...m, def: { name: own(m.def, 'name') } }, m, out, projectSays(m, m, old, now));
  }
  return out;
}

/** The model, or a version of it that is still described, had a file and has none now. */
function fileGone(was: Model, next: Model, old: Side, now: Side): boolean {
  const [a, b] = [fileGroups(was.name, was.def), fileGroups(next.name, next.def)];
  if (a.has('') !== b.has('')) return old.hasFile([...a.values()].flat(), was.root) && !now.hasFile([...b.values()].flat(), next.root);
  return [...a].some(([id, stems]) => b.has(id) && old.hasFile(stems, was.root) && !now.hasFile([...stems, ...(b.get(id) as string[])], next.root));
}

/** What `models` in dbt_project.yml says for each file of a model: the settings of its folders, where the deepest one wins. */
function folderSettings(model: Model, side: Side): Obj[] {
  const project = side.projects.get(model.root)?.value;
  if (!project?.ok) return [];
  const stems = new Set([...fileGroups(model.name, model.def).values()].flat());
  const out = new Map<string, Obj>();
  for (const dir of [modelPaths(project.value)].flat().filter((d) => typeof d === 'string')) {
    const top = posix.join(model.root, dir, '/').replace(/^\.\/$/, '');
    for (const path of side.code) {
      const steps = path.slice(top.length).replace(/\.(sql|py)$/i, '').split('/');
      if (!path.startsWith(top) || !stems.has(steps.at(-1) as string)) continue;
      const got: Obj = {};
      let at = own(project.value, 'models');
      for (const step of [undefined, String(own(project.value, 'name')), ...steps]) {
        if (step !== undefined) at = own(at, step);
        if (!isObj(at)) break;
        // Without a plus sign, a key that holds a mapping is a folder.
        for (const [k, v] of Object.entries(at)) if (k.startsWith('+') || !isObj(v)) got[k.replace(/^\+/, '')] = v;
      }
      out.set(canon(got), got);
    }
  }
  return [...out.values()];
}

/** Settings that change how a relation is stored or described, and neither its name, its columns nor its rows. */
const STORAGE = new Set(['docs', 'persist_docs', 'indexes', 'cluster_by', 'clustered_by', 'automatic_clustering', 'liquid_clustered_by', 'auto_liquid_cluster', 'buckets']);
/** The materializations of dbt and its adapters that build something with the name of the model. A project can define others. */
const BUILT = new Set(['table', 'view', 'incremental', 'materialized_view', 'dynamic_table', 'streaming_table']);

/** Could `models` (or for a test, `data_tests`) in a dbt_project.yml say something about this setting? Yes when the file cannot be seen or read. */
type Says = (key: string, section?: 'models' | 'tests') => boolean;
function projectSays(was: Model, next: Model, old: Side, now: Side): Says {
  const values = [old.projects.get(was.root), now.projects.get(next.root)].map((p) => p?.value);
  const has = (v: unknown, key: string): boolean => {
    if (Array.isArray(v)) return v.some((x) => has(x, key));
    return isObj(v) && Object.entries(v).some(([k, x]) => canonicalKey(k.replace(/^\+/, '')) === key || has(x, key));
  };
  return (key, section = 'models') => values.some((v) => !v?.ok || (section === 'models' ? ['models'] : ['tests', 'data_tests']).some((s) => has(own(v.value, s), key)));
}

/** Settings that differ because the file of a model moved. When dbt_project.yml itself changed, that is reported for all models. */
function otherFolder(was: Model, next: Model, old: Side, now: Side): string[] {
  const all = (m: Model, s: Side): unknown => own((s.projects.get(m.root)?.value as { value?: unknown } | undefined)?.value, 'models');
  if (canon(all(was, old)) !== canon(all(next, now))) return [];
  const [before, after] = [folderSettings(was, old), folderSettings(next, now)];
  if (before.length === 0 || after.length === 0) return [];
  const keys = new Set([...before, ...after].flatMap((o) => Object.keys(o)));
  return [...keys].filter((k) => {
    if (['tags', 'meta'].includes(k) || STORAGE.has(k)) return false;
    const [x, y] = [before, after].map((list) => list.map((o) => own(o, k)));
    if (canon(x) === canon(y)) return false;
    return k !== 'materialized' || (y as unknown[]).some((v) => !BUILT.has(String(v)));
  });
}

/** Where two values differ, as dotted keys. */
function changedKeys(a: unknown, b: unknown, at: string): string[] {
  if (canon(a) === canon(b)) return [];
  if (!isObj(a) || !isObj(b)) return [at];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => changedKeys(own(a, k), own(b, k), `${at}.${k}`));
}

/** Keys of dbt_project.yml that say nothing about how a model is built, named or tested. A change to any other key is reported. */
const NOT_FOR_MODELS = new Set([
  'version', 'config-version', 'require-dbt-version', 'clean-targets', 'target-path', 'log-path', 'packages-install-path',
  'test-paths', 'analysis-paths', 'docs-paths', 'asset-paths', 'seed-paths', 'data-paths', 'snapshot-paths',
  'seeds', 'snapshots', 'sources', 'exposures', 'metrics', 'semantic-models', 'saved-queries', 'unit_tests',
]);

/** What in dbt_project.yml can change every model. */
function diffProjects(old: Side, now: Side, out: Change[]): void {
  const arrived = [...now.projects].filter(([root]) => !old.projects.has(root)).map(([, p]) => p);
  const left = [...old.projects.keys()].filter((root) => !now.projects.has(root));
  for (const [root, project] of now.projects) {
    if (old.projects.has(root) || left.length === 1) continue;
    const under = (m: Model): boolean => root === '' || m.file.startsWith(`${root}/`);
    if ([...old.models.values()].some(under) && [...now.models.values()].some(under)) out.push(change('DBT019', project.file, '', 'dbt_project.yml was added, and it applies to models that were there before.'));
  }
  for (const [root, was] of old.projects) {
    const next = now.projects.get(root) ?? (arrived.length === 1 && left.length === 1 ? arrived[0] : undefined);
    if (!next) {
      // When its models are gone too, they are reported one by one.
      if ([...now.models.values()].some((m) => root === '' || m.file.startsWith(`${root}/`))) out.push(change('DBT019', was.file, '', 'dbt_project.yml was removed, and models it applied to are still there.'));
      continue;
    }
    if (was.text === next.text) continue;
    if (!was.value.ok || !next.value.ok) {
      out.push(change('DBT902', next.file, '', `dbt_project.yml cannot be read in the ${next.value.ok ? 'old' : 'new'} revision.`));
      continue;
    }
    const [a, b] = [was.value.value, next.value.value];
    const others = [...new Set([a, b].flatMap((v) => (isObj(v) ? Object.keys(v) : [])))].filter((k) => !NOT_FOR_MODELS.has(k) && k !== 'model-paths' && k !== 'source-paths');
    const keys = [...changedKeys(modelPaths(a), modelPaths(b), 'model-paths'), ...others.flatMap((k) => changedKeys(own(a, k) ?? undefined, own(b, k) ?? undefined, k))];
    if (keys.length === 0) continue;
    const named = keys.slice(0, 20).map((k) => clip(k, 100)).join(', ');
    out.push(change('DBT019', next.file, '', `Changed for all models it applies to: ${named}${keys.length > 20 ? ` and ${keys.length - 20} more` : ''}. The tool does not work out which models that reaches.`));
  }
}

type Contract = 'on' | 'off' | 'absent';

function contractValue(def: Obj): unknown {
  for (const c of [own(own(def, 'config'), 'contract'), own(def, 'contract')]) {
    const v = isObj(c) ? own(c, 'enforced') : c;
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

function contract(def: Obj): Contract {
  const v = contractValue(def);
  if (v === undefined) return 'absent';
  // A Jinja expression cannot be read here. Taking it as "on" never hides a breaking change.
  return isTrue(v) || isJinja(v) ? 'on' : 'off';
}

const isJinja = (v: unknown): boolean => typeof v === 'string' && /\{[{%]/.test(v);
const isTrue = (v: unknown): boolean => v === true || (typeof v === 'string' && /^(true|yes|on)$/i.test(v.trim()));
const isFalse = (v: unknown): boolean => v === false || (typeof v === 'string' && /^(false|no|off)$/i.test(v.trim()));

const contractParts = (def: Obj): unknown[] => [own(own(def, 'config'), 'contract'), own(def, 'contract')].map((c) => c ?? null);
/** Something else than a mapping with `enforced: true`, `false` or an expression. */
const oddContract = (def: Obj): boolean => contractParts(def).some((c) => {
  const v = isObj(c) ? own(c, 'enforced') : undefined;
  return c !== null && (!isObj(c) || (filled(v) && !isTrue(v) && !isFalse(v) && !isJinja(v)));
});

/** Columns by name, and whatever under `columns` could not be read that way. */
function columns(def: Obj): { named: Map<string, Obj>; odd: unknown[] } {
  const cols = own(def, 'columns');
  const named = new Map<string, Obj>();
  const odd: unknown[] = [];
  if (cols !== undefined && cols !== null && !Array.isArray(cols)) odd.push({ columns: cols });
  for (const c of Array.isArray(cols) ? cols : []) {
    const name = own(c, 'name');
    if (!isObj(c) || name === undefined || name === null) odd.push(c);
    else {
      const before = named.get(String(name));
      if (before) odd.push(before);
      named.set(String(name), c);
    }
  }
  return { named, odd };
}

const filled = (v: unknown): boolean => v !== undefined && v !== null;

function docs(def: Obj): Record<string, string> {
  const config = own(def, 'config');
  const meta = [own(def, 'meta'), own(config, 'meta')].filter(filled);
  const tags = [own(def, 'tags'), own(config, 'tags')].flat().filter(filled);
  return {
    description: canon(own(def, 'description') ?? ''),
    meta: canon(meta.every(isObj) ? Object.assign({}, ...meta) : meta),
    tags: canon([...new Set(tags.map(canon))].sort()),
  };
}

/** Keys other code in this file compares. Everything else on a model or column is a setting. */
const TOP_HANDLED = new Set(['name', 'description', 'columns', 'versions', 'latest_version', 'tests', 'data_tests', 'constraints', 'contract', 'meta', 'tags', 'config']);
const CONFIG_HANDLED = new Set(['contract', 'meta', 'tags']);
/** Other spellings dbt adapters accept for the same setting. */
const SYNONYMS: Record<string, string> = { dataset: 'schema', project: 'database', catalog: 'database', 'pre-hook': 'pre_hook', 'post-hook': 'post_hook' };
const LOCATION = new Set(['alias', 'schema', 'database']);
const canonicalKey = (key: string): string => (Object.hasOwn(SYNONYMS, key) ? (SYNONYMS[key] as string) : key);
/** dbt reads these at the top level of a model too. Any other setting counts only under `config`. */
const READ_AT_TOP = new Set(['access', 'docs']);
const ACCESS = ['private', 'protected', 'public'];

interface Setting {
  value: unknown;
  at: string;
  /** Every value stated for it. Two when the top level and `config` disagree. */
  all: string;
}

/** Settings from the top level and from `config`, where `config` wins. `nulls`: where a key is stated as null. */
function settings(def: Obj, extraHandled: string[]): { stated: Map<string, Setting>; nulls: Map<string, string> } {
  const out = new Map<string, Setting>();
  const nulls = new Map<string, string>();
  const config = own(def, 'config');
  const put = (key: string, value: unknown, at: string): void => {
    const name = canonicalKey(key);
    if (!filled(value)) {
      if (value === null) nulls.set(name, at);
      return;
    }
    const before = out.get(name);
    const all = before && before.all !== canon(value) ? `${before.all}|${canon(value)}` : canon(value);
    out.set(name, { value, at, all });
  };
  for (const [k, v] of Object.entries(def)) if (!TOP_HANDLED.has(k) && !extraHandled.includes(k)) put(k, v, ptr(k));
  if (isObj(config)) {
    for (const [k, v] of Object.entries(config)) if (!CONFIG_HANDLED.has(k)) put(k, v, ptr('config', k));
  } else put('config', config, '/config');
  return { stated: out, nulls };
}

/** The versions of a model, as entries. Undefined when it has none. An entry that cannot be read is an empty one. */
function versionsOf(def: Obj): Obj[] | undefined {
  const versions = own(def, 'versions');
  if (!filled(versions) || (Array.isArray(versions) && versions.length === 0)) return undefined;
  return [versions].flat().map((v) => (isObj(v) ? v : {}));
}

/** Does a version state this itself? Then what the model says about it does not reach that version. */
const versionStates = (v: Obj, key: string): boolean => [v, own(v, 'config')].some((o) => isObj(o) && Object.keys(o).some((k) => canonicalKey(k) === key));

/**
 * The name of what dbt builds for a model without versions is its alias, or else its own name:
 * https://docs.getdbt.com/docs/build/custom-aliases
 * With versions it builds one relation for each, and "the default resolved alias for a versioned model is
 * <model_name>_v<v>": https://docs.getdbt.com/reference/resource-properties/versions#alias
 * An alias can be set "within the version yaml, or the versioned model's definition" (the same page), and what the model
 * says holds for every version that does not say how it differs:
 * https://docs.getdbt.com/docs/mesh/govern/model-versions
 *
 * So an alias on the model that comes, goes or changes moves every version without an alias of its own, also when it is
 * the name of the model. The documentation does not settle what is left: no version uses it, or it is the default name of
 * one, which a macro of the project can change. Nor does it say in the YAML whether there is also a view with the name
 * of the model: https://docs.getdbt.com/reference/resource-configs/latest_version_pointer
 */
function movesVersion(model: string, versions: Obj[], x: unknown, y: unknown): boolean {
  return versions.some((v) => {
    const id = own(v, 'v');
    if (versionStates(v, 'alias') || !filled(id) || typeof id === 'object') return false;
    const usual = [`${model}_v${String(id)}`, `${model}_v${String(id).replaceAll('.', '_')}`];
    return !(x === undefined ? usual.includes(String(y)) : y === undefined && usual.includes(String(x)));
  });
}

type Add = (rule: string, pointer: string, message: string, proof?: Proof) => void;

function diffSettings(was: Obj, now: Obj, what: string, model: string | undefined, handled: string[], at: string, add: Add, says: Says): void {
  const [{ stated: a, nulls: nullsA }, { stated: b, nulls: nullsB }] = [settings(was, handled), settings(now, handled)];
  const versions = model === undefined ? undefined : (versionsOf(now) ?? versionsOf(was));
  // dbt takes a null, and then not what dbt_project.yml says. Its documentation does not say what each one means.
  for (const key of new Set([...nullsA.keys(), ...nullsB.keys()])) {
    if (nullsA.has(key) === nullsB.has(key) || a.has(key) || b.has(key) || STORAGE.has(key)) continue;
    add('DBT901', at + ((nullsB.get(key) ?? nullsA.get(key)) as string), `${key} of ${what} ${nullsB.has(key) ? 'is now stated as null' : 'was stated as null and is now not stated'}. That is not the same as to say nothing, and the tool cannot say what it means.`);
  }
  const counts = (key: string, s: Setting | undefined): boolean => s !== undefined && (READ_AT_TOP.has(key) || s.at.startsWith('/config/'));
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [x, y] = [a.get(key), b.get(key)];
    if (x?.all === y?.all && (model === undefined || STORAGE.has(key) || counts(key, x) === counts(key, y))) continue;
    const where = at + ((y ?? x) as Setting).at;
    const went = `${key} of ${what} went from ${x ? show(x.value) : 'not stated'} to ${y ? show(y.value) : 'not stated'}`;
    const unknown = (): void => add('DBT901', where, `${went}. The tool cannot say what this means for readers.`);
    /** One revision states the default and the other states nothing: the same, unless dbt_project.yml states something else. */
    const byDefault = (): void => {
      if (x && y) unknown();
      else if (nullsA.has(key) || nullsB.has(key)) unknown();
      else if (says(key)) add('DBT901', where, `${went}. dbt_project.yml may say something else when the model says nothing.`);
    };
    if (x?.all === y?.all) {
      add('DBT901', where, `${key} of ${what} moved ${counts(key, y) ? 'into' : 'out of'} config. dbt may not read it at the top level.`);
    } else if (model === undefined || canon(x?.value) === canon(y?.value)) {
      unknown();
    } else if (key === 'alias' && versions) {
      if (movesVersion(model, versions, x?.value, y?.value)) add('DBT013', where, `${went}. Each version without an alias of its own is now built with another name, so readers query a name that is no longer updated.`);
      else unknown();
    } else if (LOCATION.has(key)) {
      // Without an alias, the name of the model is used.
      const name = (s: Setting | undefined): string => canon(s?.value ?? (key === 'alias' ? model : undefined));
      if (name(x) !== name(y)) add('DBT013', where, `${went}, so readers query a name that is no longer updated.`);
      else byDefault();
    } else if (key === 'enabled') {
      const state = (s: Setting | undefined): boolean | undefined => (!s || isTrue(s.value) ? true : isFalse(s.value) ? false : undefined);
      const [p, q] = [state(x), state(y)];
      if (q === false && p !== false) add('DBT014', where, `${what} is now disabled, so it is no longer built.`);
      else if (p === false && q === true) add('DBT017', where, `${what} is now enabled.`, 'more access');
      else if (p === true && q === true) {
        // Stated for the first time, it cannot take anything away.
        if (x && !y) byDefault();
      }
      else unknown();
    } else if (key === 'access') {
      const level = (s: Setting | undefined): number => (s ? ACCESS.indexOf(String(s.value).toLowerCase()) : 1);
      const [p, q] = [level(x), level(y)];
      if (p < 0 || q < 0) unknown();
      else if (q < p) add('DBT015', where, `${went}${x ? '' : ' (dbt uses protected when nothing is stated)'}.`);
      else if (q > p) add('DBT017', where, `${went}.`, 'more access');
      else byDefault();
    } else if (key === 'materialized' && String(y?.value).toLowerCase() === 'ephemeral') {
      add('DBT018', where, `${went}, so its table or view is no longer built.`);
    } else if (key === 'materialized') {
      // When nothing is stated, or an expression, or a materialization of the project itself, it may build nothing.
      if (counts(key, y) && BUILT.has(String(y?.value))) add('DBT017', where, `${went}.`, 'same relation');
      else unknown();
    } else if (key === 'group' && [a, b].some((m) => m.has('access') && !ACCESS.includes(String(m.get('access')?.value).toLowerCase()))) {
      unknown();
    } else if (key === 'group' && [a, b].every((m) => String(m.get('access')?.value).toLowerCase() === 'private')) {
      add('DBT020', where, `${went}. The model is private, so the models of its old group can no longer use it.`);
    } else if (key === 'group' && !b.has('access')) {
      add('DBT901', where, `${went}. The YAML of the model does not state its access, which may be set in dbt_project.yml or in SQL. If it is private, the models of its old group can no longer use it.`);
    } else if (key === 'group' && versions?.some((v) => versionStates(v, 'access'))) {
      add('DBT901', where, `${went}. A version of the model states its own access. If it is private, the models of its old group can no longer use it.`);
    } else if (key === 'group') {
      if (['protected', 'public'].includes(String(b.get('access')?.value).toLowerCase())) add('DBT017', where, `${went}. Models of every group can use it.`, 'more access');
      else unknown();
    } else if (STORAGE.has(key)) add('DBT017', where, `${went}.`, 'same relation');
    else unknown();
  }
}

/** Names that mean the same type wherever an adapter knows both. */
const TYPE_NAMES: Record<string, string> = { int: 'integer', bool: 'boolean', decimal: 'numeric' };

/** One spelling for a type made of plain words and numbers, or an array of one. In any other type, case and spaces may mean something: a quoted name, a value of an enum. */
function sameType(stated: string): string {
  const t = stated.trim().replace(/\s+/g, ' ').replace(/ ?([(),<>]) ?/g, '$1').toLowerCase();
  const inner = /^array<(.*)>$/.exec(t)?.[1];
  if (inner !== undefined && PLAIN_TYPE.test(inner)) return `array<${inner}>`;
  if (!PLAIN_TYPE.test(t)) return stated;
  const m = /^([a-z]+)(\([\d,]*\))?$/.exec(t);
  return m && Object.hasOwn(TYPE_NAMES, m[1] as string) ? `${TYPE_NAMES[m[1] as string]}${m[2] ?? ''}` : t;
}
const PLAIN_TYPE = /^[a-z][a-z0-9_ ]*(\([\d,]*\)[a-z ]*)?(\[\])*$/;

function diffModel(was: Model, now: Model, out: Change[], says: Says): void {
  const at = ptr('models', now.name);
  const add: Add = (rule, pointer, message, proof) => void out.push(change(rule, now.file, at + pointer, message, proof));
  const model = show(now.name);
  const same = (key: string): boolean => canon(own(was.def, key) ?? undefined) === canon(own(now.def, key) ?? undefined);

  const versioned = filled(own(was.def, 'versions')) || filled(own(now.def, 'versions'));
  if (!same('versions')) add('DBT900', '/versions', `The versions block of model ${model} changed. The tool does not analyse versions.`);
  if (!same('latest_version')) {
    if (versioned) add('DBT900', '/latest_version', `latest_version of model ${model} changed, so an unpinned ref now reads another version.`);
    else add('DBT901', '/latest_version', `latest_version of model ${model} changed, but the model has no versions.`);
  }

  const [before, after] = [contract(was.def), contract(now.def)];
  if ((oddContract(was.def) || oddContract(now.def)) && canon(contractParts(was.def)) !== canon(contractParts(now.def))) {
    add('DBT901', '/config/contract', `The contract of model ${model} changed, and the tool cannot read it.`);
  } else if (before === 'on' && after !== 'on') {
    add('DBT007', '/config/contract', `The contract of model ${model} is no longer ${after === 'off' ? 'enforced' : 'stated as enforced here'}.`);
  } else if (before === 'absent' && isJinja(contractValue(now.def))) {
    add('DBT901', '/config/contract', `An expression now decides whether the contract of model ${model} is enforced. Until now dbt_project.yml could decide it.`);
  } else if (before !== 'on' && after === 'on') add('DBT021', '/config/contract', `The contract of model ${model} is now enforced. From now on dbt builds the columns in the order of the YAML, which may not be the order of the SQL, and it can round a numeric column whose type states no precision. The tool does not read the SQL.`);
  else if (before !== after) {
    add('DBT901', '/config/contract', `The contract of model ${model} was ${before === 'off' ? 'stated as not enforced and is now not stated' : 'not stated and is now stated as not enforced'}. dbt_project.yml decides when nothing is stated, and the tool does not read it.`);
  } else if (before === 'on' && (isJinja(contractValue(was.def)) || isJinja(contractValue(now.def))) && canon(contractValue(was.def)) !== canon(contractValue(now.def))) {
    add('DBT901', '/config/contract', `The expression that enforces the contract of model ${model} changed.`);
  } else if (before === 'on' && filled(own(own(was.def, 'config'), 'contract')) !== filled(own(own(now.def, 'config'), 'contract'))) {
    add('DBT901', '/config/contract', `The contract of model ${model} moved into or out of config. dbt may not read it at the top level.`);
  }
  const rawContract = (def: Obj): unknown[] => [own(own(def, 'config'), 'contract'), own(def, 'contract')];
  const contractRest = (def: Obj): string => canon([own(def, 'contract'), own(own(def, 'config'), 'contract')].filter(isObj).map((c) => Object.entries(c).filter(([k, v]) => k !== 'enforced' && filled(v))).flat().map(canon).sort());
  if (contractRest(was.def) !== contractRest(now.def)) add('DBT901', '/config/contract', `A contract setting other than enforced changed on model ${model}.`);
  else if (before === 'absent' && after === 'absent' && canon(rawContract(was.def)) !== canon(rawContract(now.def))) {
    add('DBT901', '/config/contract', `What the contract of model ${model} states changed, and it does not say whether it is enforced.`);
  }
  const enforced = before === 'on';
  /** No contract is enforced as far as the YAML says, and dbt_project.yml has one. */
  const inherited = before === 'absent' && says('contract');
  const note = before === 'absent' ? 'contract: not stated here' : 'contract: stated as not enforced';

  const [docsA, docsB] = [docs(was.def), docs(now.def)];
  for (const what of Object.keys(docsA)) if (docsA[what] !== docsB[what]) add('DBT011', ptr(what), `The ${what} of model ${model} changed.${what === 'tags' ? ' A job that selects models by tag may now run other ones.' : ''}`, 'documentation');
  diffSettings(was.def, now.def, `model ${model}`, now.name, [], '', add, says);

  const [{ named: ca, odd: oddA }, { named: cb, odd: oddB }] = [columns(was.def), columns(now.def)];
  if (canon(oddA) !== canon(oddB)) add('DBT901', '/columns', `Columns of model ${model} that are repeated or have no name changed.`);
  const columnSettings = (name: string, a: Obj, b: Obj): void => {
    const here = ptr('columns', name);
    diffSettings(a, b, `column ${show(name)} in model ${model}`, undefined, ['data_type'], here, add, says);
    for (const key of ['contract', 'versions', 'latest_version', 'columns']) {
      if (canon(own(a, key) ?? undefined) !== canon(own(b, key) ?? undefined)) add('DBT901', here + ptr(key), `${key} of column ${show(name)} in model ${model} changed.`);
    }
    if (canon(own(own(a, 'config'), 'contract') ?? undefined) !== canon(own(own(b, 'config'), 'contract') ?? undefined)) add('DBT901', `${here}/config/contract`, `config.contract of column ${show(name)} in model ${model} changed.`);
  };
  for (const [name, a] of ca) {
    const here = ptr('columns', name);
    const b = cb.get(name);
    if (!b) {
      if (enforced) add('DBT003', here, `Column ${show(name)} was removed from model ${model}, whose contract was enforced.`);
      else add('DBT004', here, `Column ${show(name)} was removed from the YAML of model ${model} (${note}).`);
      continue;
    }
    const stated = (c: Obj): string => (filled(own(c, 'data_type')) ? (typeof own(c, 'data_type') === 'object' ? canon(own(c, 'data_type')) : String(own(c, 'data_type'))) : '');
    const type = (c: Obj): string => sameType(stated(c));
    const [x, y] = [type(a), type(b)];
    if (x !== y) {
      const text = `data_type of column ${show(name)} in model ${model} went from ${x ? show(stated(a)) : 'not stated'} to ${y ? show(stated(b)) : 'not stated'}`;
      if (enforced) add('DBT005', `${here}/data_type`, `${text}; the contract was enforced.`);
      else if (x === '') add('DBT011', `${here}/data_type`, `data_type of column ${show(name)} in model ${model} is now described as ${show(stated(b))}.`, 'documentation');
      else add('DBT006', `${here}/data_type`, `${text} (${note}).`);
    } else if (stated(a) !== stated(b)) add('DBT011', `${here}/data_type`, `data_type of column ${show(name)} in model ${model} is the same type in another spelling, ${show(stated(b))}.`, 'same type');
    const [da, db] = [docs(a), docs(b)];
    for (const what of Object.keys(da)) if (da[what] !== db[what]) add('DBT011', here + ptr(what), `The ${what} of column ${show(name)} in model ${model} changed.`, 'documentation');
    columnSettings(name, a, b);
  }
  for (const [name, b] of cb) {
    if (ca.has(name)) continue;
    add('DBT011', ptr('columns', name), `Column ${show(name)} was added to model ${model}.`, 'new name');
    // Only an enforced contract lists every column. Without one, this column may have been there, and its settings are new.
    if (!enforced) columnSettings(name, {}, b);
  }
  // With an enforced contract, dbt builds the columns in the order of the YAML.
  const order = (m: Map<string, Obj>, other: Map<string, Obj>): string => canon([...m.keys()].filter((k) => other.has(k)));
  if (before !== 'on' && after === 'on') {
    // DBT021 says it.
  } else if ((enforced || inherited) && order(ca, cb) !== order(cb, ca)) add('DBT901', '/columns', `The order of the columns of model ${model} changed. With an enforced contract, dbt builds them in that order.`);
  else if ((enforced || inherited) && [...cb.keys()].slice(0, [...ca.keys()].filter((k) => cb.has(k)).length).some((k) => !ca.has(k))) add('DBT901', '/columns', `A column was added to model ${model} before one that was there. With an enforced contract, dbt builds the columns in that order, and some queries read them by position.`);

  // For a version that enforces a contract of its own, the columns of the model are more than documentation. And a version
  // that lists columns of its own has them after those of the model, so also one that is added at the end moves them:
  // https://docs.getdbt.com/reference/resource-properties/versions#include
  const built = (cols: Map<string, Obj>): string => canon([...cols].map(([name, c]) => [name, own(c, 'data_type') ?? undefined]));
  if (built(ca) !== built(cb)) {
    const some = (states: (version: Obj) => boolean): boolean => [was.def, now.def].some((def) => versionsOf(def)?.some(states));
    if (!enforced && some((v) => oddContract(v) || contract(v) === 'on')) add('DBT900', '/columns', `The names, types or order of the columns of model ${model} changed, and a version of it states a contract of its own. The tool does not analyse versions.`);
    else if ((enforced || inherited) && some((v) => filled(own(v, 'columns')))) add('DBT900', '/columns', `The names, types or order of the columns of model ${model} changed, and a version of it states columns of its own. The tool does not analyse versions.`);
  }

  diffChecks(was.def, now.def, ca, cb, add, says);
}

interface Check {
  kind: string;
  cols: string[];
  /** What is checked: the arguments of any check other than not_null, unique and accepted_values. */
  core: string;
  /** Settings that make a check weaker, such as `where` or `severity: warn`. Empty when it is at full strength. */
  limits: string;
  values: string[];
  /** Description, meta and tags. */
  notes: string;
  /** Any other setting, such as `name` or `store_failures`. */
  extra: string;
  /** `enabled: false`: it checks nothing. */
  off: boolean;
  /** States a default, such as `severity: error`, or a null. */
  defaults: string;
  /** A constraint that is not one of the kinds dbt names. It is any text the database takes. */
  free: boolean;
}

const LIMITS = ['where', 'severity', 'limit', 'warn_if', 'error_if', 'fail_calc', 'enabled'];
const CHECK_NOTES = ['description', 'meta', 'tags'];
const CHECK_SETTINGS = ['name', 'store_failures', 'store_failures_as', 'alias', 'schema', 'database', 'group', 'docs', 'warn_unenforced', 'warn_unsupported'];
const KNOWN = new Set(['not_null', 'unique', 'accepted_values']);

/** Tests, data_tests and constraints, from the model and its columns, in one shape. `odd` holds what cannot be read. */
function checks(def: Obj): { list: Check[]; odd: string } {
  const list: Check[] = [];
  const odd: unknown[] = [];
  const scan = (owner: Obj, column: string | undefined): void => {
    for (const key of ['tests', 'data_tests', 'constraints']) {
      const entries = own(owner, key);
      if (filled(entries) && !Array.isArray(entries)) odd.push([column, key, entries]);
      for (const entry of Array.isArray(entries) ? (entries as unknown[]) : []) {
        let kind: string;
        let args: Obj = {};
        if (typeof entry === 'string') kind = entry;
        else if (!isObj(entry) || Object.keys(entry).length === 0) {
          odd.push([column, key, entry]);
          continue;
        } else if (key === 'constraints') {
          kind = String(entry.type ?? '');
          args = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'type'));
        } else if (filled(own(entry, 'test_name'))) {
          kind = String(entry.test_name);
          args = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'test_name'));
        } else {
          kind = Object.keys(entry)[0] as string;
          const inner = entry[kind];
          // Settings indented to the level of the test name belong to the test too.
          args = Object.fromEntries([...Object.entries(entry).slice(1), ...(isObj(inner) ? Object.entries(inner) : filled(inner) ? [['', inner]] : [])]);
        }
        kind = kind.trim().replace(/^dbt\./, '').toLowerCase();
        const { config, arguments: named, ...rest } = args;
        const given: Obj = { ...rest, ...(isObj(named) ? named : filled(named) ? { arguments: named } : {}) };
        const setting: Obj = { ...(isObj(config) ? config : filled(config) ? { config } : {}) };
        for (const k of [...LIMITS, ...CHECK_NOTES, ...CHECK_SETTINGS]) {
          if (!Object.hasOwn(given, k)) continue;
          if (!Object.hasOwn(setting, k)) setting[k] = given[k];
          delete given[k];
        }
        const take = (from: Obj, keys: string[]): Obj => {
          const got: Obj = {};
          for (const k of keys) {
            if (filled(own(from, k))) got[k] = from[k];
            delete from[k];
          }
          return got;
        };
        // dbt_project.yml can set these for all tests, and what a null does then the documentation does not say.
        const defaults = LIMITS.filter((k) => own(setting, k) === null).map((k) => `${k}: null`);
        const limits = take(setting, LIMITS);
        const off = isFalse(limits.enabled);
        if (filled(limits.enabled) && (off || isTrue(limits.enabled))) {
          if (!off) defaults.push('enabled');
          delete limits.enabled;
        }
        if (String(limits.severity ?? '').toLowerCase() === 'error') {
          defaults.push('severity');
          delete limits.severity;
        }
        const notes = take(setting, CHECK_NOTES);
        const { columns: many, column_name: single } = take(given, ['columns', 'column_name']);
        const on = many ?? single;
        const cols = (on === undefined ? (column === undefined ? [] : [column]) : [on].flat().map((c) => (isObj(c) ? canon(c) : String(c)))).sort();
        const values = kind === 'accepted_values' ? [take(given, ['values']).values].flat().map((v) => (isObj(v) ? canon(v) : String(v))) : [];
        const isKnown = KNOWN.has(kind) || kind === 'primary_key';
        const left = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => filled(v)));
        const text = (o: Obj): string => (Object.keys(o).length > 0 ? canon(o) : '');
        const base: Check = {
          kind,
          cols,
          core: isKnown ? '' : text(left(given)),
          limits: text(limits),
          values,
          notes: text(notes),
          extra: text(left(isKnown ? { ...setting, ...given } : setting)),
          off,
          defaults: defaults.join(),
          free: key === 'constraints' && !['not_null', 'unique', 'primary_key', 'foreign_key', 'check'].includes(kind),
        };
        if (kind === 'primary_key') {
          for (const c of cols) list.push({ ...base, kind: 'not_null', cols: [c] });
          list.push({ ...base, kind: 'unique' });
        } else if (kind === 'not_null' && cols.length > 1) for (const c of cols) list.push({ ...base, cols: [c] });
        else list.push(base);
      }
    }
  };
  scan(def, undefined);
  for (const [name, c] of columns(def).named) scan(c, name);
  return { list, odd: canon(odd) };
}

function diffChecks(was: Obj, now: Obj, ca: Map<string, Obj>, cb: Map<string, Obj>, addAny: Add, says: Says): void {
  const [a, b] = [checks(was), checks(now)];
  if (a.odd !== b.odd) addAny('DBT901', '/tests', 'An entry under tests, data_tests or constraints that the tool cannot read changed.');
  const group = (list: Check[]): Map<string, Check[]> => {
    const m = new Map<string, Check[]>();
    for (const c of list) m.set(canon([c.kind, c.cols]), [...(m.get(canon([c.kind, c.cols])) ?? []), c]);
    return m;
  };
  const [ga, gb] = [group(a.list), group(b.list)];
  for (const key of new Set([...ga.keys(), ...gb.keys()])) {
    const [allX, allY] = [ga.get(key) ?? [], gb.get(key) ?? []];
    const unlisted = LIMITS.some((k) => says(k, 'tests'));
    const as = (list: Check[]): string => canon(list.map((c) => canon({ ...c, defaults: unlisted ? c.defaults : '' })).sort());
    if (as(allX) === as(allY)) continue;
    const { kind, cols } = (allX[0] ?? allY[0]) as Check;
    // A removed or added column is reported once, as a column.
    const only = cols.length === 1 ? (cols[0] as string) : undefined;
    if (only !== undefined && ca.has(only) !== cb.has(only)) continue;
    const at = only !== undefined && cb.has(only) ? ptr('columns', only, kind) : ptr(kind);
    const where = cols.length > 0 ? `${kind} on ${showList(cols)}` : kind;
    const rules = new Set<string>();
    const [x, y] = [allX.filter((c) => !c.off), allY.filter((c) => !c.off)];
    // Every check that was there is still there or has a stricter one in its place. This is the proof for all that is safe below.
    const kept = x.every((c) => y.some((d) => d.core === c.core && (d.limits === c.limits || (d.limits === '' && !c.limits.includes('fail_calc'))) && (kind !== 'accepted_values' || d.values.every((v) => c.values.includes(v)))));
    const proven = kept && !allY.some((c) => c.free) && (x.length === 0 || canon([...new Set(x.map((c) => c.defaults))].sort()) === canon([...new Set(y.map((c) => c.defaults))].sort()) || !unlisted);
    const add = (rule: string, message: string): void => {
      rules.add(rule);
      if (RULES[rule] !== 'safe') addAny(rule, at, message);
      else if (rule === 'DBT011') addAny(rule, at, message, 'documentation');
      else if (proven) addAny(rule, at, message, 'stricter check');
      else if (!['DBT008', 'DBT009', 'DBT016'].some((r) => rules.has(r))) addAny('DBT901', at, `${message} The tool cannot prove that every check that was there still applies.`);
    };
    const loss = kind === 'accepted_values' ? 'DBT009' : KNOWN.has(kind) ? 'DBT008' : 'DBT016';

    const cores = (list: Check[]): Map<string, Set<string>> => {
      const m = new Map<string, Set<string>>();
      for (const c of list) m.set(c.core, (m.get(c.core) ?? new Set()).add(c.limits));
      return m;
    };
    const [cx, cy] = [cores(x), cores(y)];
    const gone = [...cx.keys()].filter((c) => !cy.has(c));
    const fresh = [...cy.keys()].filter((c) => !cx.has(c));
    if (gone.length > 0) add(loss, fresh.length > 0 ? `Check ${where} no longer checks the same thing: its arguments changed.` : `Check ${where} was removed.`);
    // An edited check is a removed one, and not an addition.
    else if (fresh.length > 0) add('DBT012', `Check ${where} was added.`);
    for (const [core, sx] of cx) {
      const sy = cy.get(core);
      if (!sy) continue;
      if (!sy.has('') && [...sx].some((s) => !sy.has(s))) add(loss, `Check ${where} no longer applies as it did: its settings changed, for example where or severity.`);
      else if ([...sy].some((s) => !sx.has(s))) add('DBT012', sy.has('') ? `Check ${where} now applies in full.` : `Check ${where} was added with other settings.`);
    }
    if (kind === 'accepted_values' && x.length > 0 && y.length > 0) {
      const allowed = (list: Check[]): string[] => (list[0]?.values ?? []).filter((v) => list.every((c) => c.values.includes(v)));
      const [va, vb] = [allowed(x), allowed(y)];
      const gained = vb.filter((v) => !va.includes(v));
      const lost = va.filter((v) => !vb.includes(v));
      if (gained.length > 0) add('DBT009', `accepted_values on ${showList(cols)} now also allows ${showList(gained)}.`);
      if (lost.length > 0) add('DBT010', `accepted_values on ${showList(cols)} no longer allows ${showList(lost)}.`);
      if (canon([...va].sort()) === canon([...vb].sort()) && canon(va) !== canon(vb) && proven) rules.add('order');
    }
    if (x.length > 0 && y.length > 0) {
      const set = (list: Check[], f: 'notes' | 'extra'): string => canon([...new Set(list.map((c) => c[f]))].sort());
      if (set(x, 'notes') !== set(y, 'notes')) add('DBT011', `The description, meta or tags of check ${where} changed.`);
      if (set(x, 'extra') !== set(y, 'extra')) add('DBT901', `A setting of check ${where} changed that the tool does not know the effect of, for example name or store_failures.`);
    }
    // Nothing above explains the difference, for example a disabled check that came or went.
    if (rules.size === 0) add('DBT901', `Check ${where} changed in a way the tool cannot judge.`);
  }
}
