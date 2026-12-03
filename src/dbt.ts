import { posix } from 'node:path';
import { parseDocument } from 'yaml';
import { change, type Change } from './types.js';
import { canon, inSkippedDir, isObj, own, ptr, show, showList, type Obj } from './util.js';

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

/** Does this YAML describe models? A file that cannot be parsed is judged on its text. */
export function describesModels(text: string | undefined): boolean {
  if (text === undefined || !text.includes('models')) return false;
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
  code: { root: string; stem: string }[];
}

/** Folders of a dbt project whose .sql files are not models. */
const NOT_MODELS = new Set(['analyses', 'analysis', 'tests', 'data-tests', 'macros']);

function read(files: Record<string, string>): Side {
  const paths = Object.keys(files).filter((p) => !inSkippedDir(p));
  const dir = (p: string): string => (posix.dirname(p) === '.' ? '' : posix.dirname(p));
  const roots = new Set(paths.filter(isProjectFile).map(dir));
  const rootOf = (p: string): string => {
    for (let d = dir(p); ; d = dir(d)) {
      if (roots.has(d) || d === '' || d === '/') return d;
    }
  };
  const side: Side = { models: new Map(), duplicates: new Map(), broken: new Map(), roots, code: [] };
  for (const path of paths) {
    const root = rootOf(path);
    if (/\.(sql|py)$/i.test(path)) {
      const first = path.slice(root === '' ? 0 : root.length + 1).split('/')[0] ?? '';
      if (!NOT_MODELS.has(first)) side.code.push({ root, stem: posix.basename(path).replace(/\.(sql|py)$/i, '') });
      continue;
    }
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

export function diffDbt(oldFiles: Record<string, string>, newFiles: Record<string, string>): Change[] {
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
      const [da, db] = [old.duplicates.get(key), now.duplicates.get(nextKey)];
      if (da || db) {
        if (canon((da ?? [was]).map((m) => m.def)) !== canon((db ?? [next]).map((m) => m.def))) {
          out.push(change('DBT902', next.file, ptr('models', was.name), `Model ${show(was.name)} is described more than once, so its changes cannot be judged.`));
        }
      } else diffModel(was, next, out);
      continue;
    }
    if (now.broken.has(was.file) && newFiles[was.file] !== undefined) continue; // already reported as DBT902
    const stems = new Set([was.name]);
    const versions = own(was.def, 'versions');
    for (const v of Array.isArray(versions) ? versions : []) {
      stems.add(`${was.name}_v${String(own(v, 'v'))}`);
      const definedIn = own(v, 'defined_in');
      if (typeof definedIn === 'string') stems.add(definedIn);
    }
    const remains = now.code.some((c) => stems.has(c.stem) && (!here || c.root === was.root));
    const at = ptr('models', was.name);
    if (remains) out.push(change('DBT002', was.file, at, `Model ${show(was.name)} is no longer described in YAML; its file is still there.`));
    else out.push(change('DBT001', was.file, at, `Model ${show(was.name)} was removed, and no .sql or .py file with its name remains.`));
    if (remains && versions !== undefined) out.push(change('DBT900', was.file, `${at}/versions`, `The versions of model ${show(was.name)} are no longer described.`));
  }
  for (const [key, m] of now.models) {
    if (!matched.has(key)) out.push(change('DBT011', m.file, ptr('models', m.name), `Model ${show(m.name)} was added.`));
  }
  return out;
}

type Contract = 'on' | 'off' | 'absent';

function contract(def: Obj): Contract {
  for (const c of [own(own(def, 'config'), 'contract'), own(def, 'contract')]) {
    const v = isObj(c) ? own(c, 'enforced') : c;
    if (v === undefined || v === null) continue;
    // A Jinja expression cannot be read here. Taking it as "on" never hides a breaking change.
    return v === true || (typeof v === 'string' && /^(true|yes|on)$|\{[{%]/i.test(v.trim())) ? 'on' : 'off';
  }
  return 'absent';
}

function columns(def: Obj): Map<string, Obj> {
  const cols = own(def, 'columns');
  const out = new Map<string, Obj>();
  for (const c of Array.isArray(cols) ? cols : []) {
    const name = own(c, 'name');
    if (isObj(c) && name !== undefined && name !== null) out.set(String(name), c);
  }
  return out;
}

function docs(def: Obj): Record<string, string> {
  const config = own(def, 'config');
  const meta = [own(def, 'meta'), own(config, 'meta')].filter(isObj);
  const tags = [own(def, 'tags'), own(config, 'tags')].flat().filter((t) => t !== undefined && t !== null);
  return {
    description: canon(own(def, 'description') ?? ''),
    meta: canon(Object.assign({}, ...meta)),
    tags: canon(tags.map(canon).sort()),
  };
}

function diffModel(was: Model, now: Model, out: Change[]): void {
  const at = ptr('models', now.name);
  const add = (rule: string, pointer: string, message: string): void => void out.push(change(rule, now.file, at + pointer, message));
  const model = show(now.name);

  if (canon(own(was.def, 'versions')) !== canon(own(now.def, 'versions'))) {
    add('DBT900', '/versions', `The versions block of model ${model} changed. The tool does not analyse versions.`);
  } else if (own(now.def, 'versions') !== undefined && canon(own(was.def, 'latest_version')) !== canon(own(now.def, 'latest_version'))) {
    add('DBT900', '/latest_version', `latest_version of model ${model} changed, so an unpinned ref now reads another version.`);
  }

  const [before, after] = [contract(was.def), contract(now.def)];
  if (before === 'on' && after !== 'on') {
    add('DBT007', '/config/contract', `The contract of model ${model} is no longer ${after === 'off' ? 'enforced' : 'stated as enforced here'}.`);
  } else if (before !== 'on' && after === 'on') add('DBT011', '/config/contract', `The contract of model ${model} is now enforced.`);
  const enforced = before === 'on';
  const note = before === 'absent' ? 'contract: not stated here' : 'contract: stated as not enforced';

  for (const [what, value] of Object.entries(docs(was.def))) {
    if (docs(now.def)[what] !== value) add('DBT011', ptr(what), `The ${what} of model ${model} changed.`);
  }

  const [ca, cb] = [columns(was.def), columns(now.def)];
  for (const [name, a] of ca) {
    const here = ptr('columns', name);
    const b = cb.get(name);
    if (!b) {
      if (enforced) add('DBT003', here, `Column ${show(name)} was removed from model ${model}, whose contract was enforced.`);
      else add('DBT004', here, `Column ${show(name)} was removed from the YAML of model ${model} (${note}).`);
      continue;
    }
    const type = (c: Obj): string => {
      const t = own(c, 'data_type');
      return t === undefined || t === null ? '' : String(t).trim().replace(/\s+/g, ' ').toLowerCase();
    };
    const [x, y] = [type(a), type(b)];
    if (x !== y) {
      const text = `data_type of column ${show(name)} in model ${model} went from ${x ? show(String(own(a, 'data_type'))) : 'not stated'} to ${y ? show(String(own(b, 'data_type'))) : 'not stated'}`;
      if (enforced) add('DBT005', `${here}/data_type`, `${text}; the contract was enforced.`);
      else if (x === '') add('DBT011', `${here}/data_type`, `data_type of column ${show(name)} in model ${model} is now described as ${show(String(own(b, 'data_type')))}.`);
      else add('DBT006', `${here}/data_type`, `${text} (${note}).`);
    }
    for (const [what, value] of Object.entries(docs(a))) {
      if (docs(b)[what] !== value) add('DBT011', here + ptr(what), `The ${what} of column ${show(name)} in model ${model} changed.`);
    }
  }
  for (const name of cb.keys()) if (!ca.has(name)) add('DBT011', ptr('columns', name), `Column ${show(name)} was added to model ${model}.`);

  diffChecks(checks(was.def), checks(now.def), ca, cb, add);
}

interface Check {
  kind: string;
  cols: string[];
  /** Settings that make a check weaker, such as `where` or `severity: warn`. Empty when it is at full strength. */
  limits: string;
  values?: string[];
  body: string;
}

/** Tests, data_tests and constraints, from the model and its columns, in one shape. */
function checks(def: Obj): Check[] {
  const out: Check[] = [];
  const scan = (owner: Obj, column: string | undefined): void => {
    for (const key of ['tests', 'data_tests', 'constraints']) {
      const list = own(owner, key);
      for (const entry of Array.isArray(list) ? list : []) {
        let kind: string;
        let args: Obj;
        if (key === 'constraints') {
          if (!isObj(entry)) continue;
          kind = String(own(entry, 'type') ?? '');
          args = entry;
        } else if (typeof entry === 'string') [kind, args] = [entry, {}];
        else if (isObj(entry) && own(entry, 'test_name') !== undefined) [kind, args] = [String(entry.test_name), entry];
        else if (isObj(entry) && Object.keys(entry).length > 0) {
          kind = Object.keys(entry)[0] as string;
          const inner = entry[kind];
          args = isObj(inner) ? inner : {};
        } else continue;
        kind = kind.trim().replace(/^dbt\./, '').toLowerCase();
        const inner = own(args, 'arguments');
        if (isObj(inner)) args = { ...args, ...inner };
        const config = { ...args, ...(isObj(args.config) ? args.config : {}) } as Obj;
        if (own(config, 'enabled') === false) continue;
        const limits: Obj = {};
        for (const k of ['where', 'severity', 'limit', 'warn_if', 'error_if', 'fail_calc', 'enabled']) {
          const v = own(config, k);
          if (v === undefined || v === null || (k === 'enabled' && v === true)) continue;
          if (k === 'severity' && String(v).toLowerCase() === 'error') continue;
          limits[k] = v;
        }
        const named = own(args, 'columns') ?? own(args, 'column_name');
        const cols = (named === undefined || named === null ? (column === undefined ? [] : [column]) : [named].flat().map(String)).sort();
        const base = { cols, limits: Object.keys(limits).length > 0 ? canon(limits) : '', body: canon(entry) };
        if (kind === 'primary_key') {
          for (const c of cols) out.push({ ...base, kind: 'not_null', cols: [c] });
          out.push({ ...base, kind: 'unique' });
        } else if (kind === 'not_null' && cols.length > 1) for (const c of cols) out.push({ ...base, kind, cols: [c] });
        else if (kind === 'accepted_values') {
          const values = own(args, 'values');
          out.push({ ...base, kind, values: [values].flat().map((v) => (isObj(v) ? canon(v) : String(v))) });
        } else out.push({ ...base, kind });
      }
    }
  };
  scan(def, undefined);
  for (const [name, c] of columns(def)) scan(c, name);
  return out;
}

function diffChecks(a: Check[], b: Check[], ca: Map<string, Obj>, cb: Map<string, Obj>, add: (rule: string, pointer: string, message: string) => void): void {
  const id = (c: Check): string => canon([c.kind, c.cols]);
  const group = (list: Check[]): Map<string, Check[]> => {
    const m = new Map<string, Check[]>();
    for (const c of list) m.set(id(c), [...(m.get(id(c)) ?? []), c]);
    return m;
  };
  const [ga, gb] = [group(a), group(b)];
  for (const key of new Set([...ga.keys(), ...gb.keys()])) {
    const x = ga.get(key) ?? [];
    const y = gb.get(key) ?? [];
    const { kind, cols } = (x[0] ?? y[0]) as Check;
    // A removed or added column is reported once, as a column.
    const only = cols.length === 1 ? (cols[0] as string) : undefined;
    if (only !== undefined && ca.has(only) !== cb.has(only)) continue;
    const at = only !== undefined && cb.has(only) ? ptr('columns', only, kind) : ptr(kind);
    const where = cols.length > 0 ? `${kind} on ${showList(cols)}` : kind;
    const known = kind === 'not_null' || kind === 'unique' || kind === 'accepted_values';
    if (!known) {
      // Only a pure addition is called safe: an edited check is a removed one plus an added one.
      const left = new Set(y.map((c) => c.body));
      if (y.length > x.length && x.every((c) => left.has(c.body))) add('DBT012', at, `Check ${where} was added.`);
      continue;
    }
    const loss = kind === 'accepted_values' ? 'DBT009' : 'DBT008';
    if (y.length === 0) add(loss, at, `Check ${where} was removed.`);
    else if (x.length === 0) add('DBT012', at, `Check ${where} was added.`);
    else {
      const [sx, sy] = [new Set(x.map((c) => c.limits)), new Set(y.map((c) => c.limits))];
      if (!sy.has('') && [...sx].some((s) => !sy.has(s))) add(loss, at, `Check ${where} no longer applies as it did: its settings changed, for example where or severity.`);
      else if (sy.has('') && !sx.has('')) add('DBT012', at, `Check ${where} now applies in full.`);
      if (kind !== 'accepted_values') continue;
      const allowed = (list: Check[]): string[] => (list[0]?.values ?? []).filter((v) => list.every((c) => c.values?.includes(v)));
      const [va, vb] = [allowed(x), allowed(y)];
      const gained = vb.filter((v) => !va.includes(v));
      const lost = va.filter((v) => !vb.includes(v));
      if (gained.length > 0) add('DBT009', at, `accepted_values on ${showList(cols)} now also allows ${showList(gained)}.`);
      if (lost.length > 0) add('DBT010', at, `accepted_values on ${showList(cols)} no longer allows ${showList(lost)}.`);
    }
  }
}
