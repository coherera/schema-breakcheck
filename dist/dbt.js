import { posix } from 'node:path';
import { parseDocument } from 'yaml';
import { change } from './types.js';
import { canon, inSkippedDir, isObj, own, ptr, show, showList } from './util.js';
/** YAML 1.2 plus merge keys, so `yes`, `y` and `on` stay distinct strings. Repeated keys: the last one wins, as in dbt. */
export function parseYaml(text) {
    try {
        const doc = parseDocument(text, { merge: true, uniqueKeys: false, intAsBigInt: true, prettyErrors: false });
        const err = doc.errors[0];
        if (err)
            return { ok: false, reason: err.message };
        return { ok: true, value: doc.toJS({ maxAliasCount: 100 }) };
    }
    catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
export function isYaml(path) {
    return /\.ya?ml$/i.test(path);
}
export function isProjectFile(path) {
    return /^dbt_project\.ya?ml$/.test(posix.basename(path));
}
/** Does this YAML describe models? A file that cannot be parsed is judged on its text. */
export function describesModels(text) {
    if (text === undefined || !text.includes('models'))
        return false;
    const y = parseYaml(text);
    return y.ok ? own(y.value, 'models') !== undefined : /^\s*(["']?)models\1\s*:/m.test(text);
}
/** Folders of a dbt project whose .sql files are not models. */
const NOT_MODELS = new Set(['analyses', 'analysis', 'tests', 'data-tests', 'macros']);
function read(files) {
    const paths = Object.keys(files).filter((p) => !inSkippedDir(p));
    const dir = (p) => (posix.dirname(p) === '.' ? '' : posix.dirname(p));
    const roots = new Set(paths.filter(isProjectFile).map(dir));
    const rootOf = (p) => {
        for (let d = dir(p);; d = dir(d)) {
            if (roots.has(d) || d === '' || d === '/')
                return d;
        }
    };
    const side = { models: new Map(), duplicates: new Map(), broken: new Map(), roots, code: [] };
    for (const path of paths) {
        const root = rootOf(path);
        if (/\.(sql|py)$/i.test(path)) {
            const first = path.slice(root === '' ? 0 : root.length + 1).split('/')[0] ?? '';
            if (!NOT_MODELS.has(first))
                side.code.push({ root, stem: posix.basename(path).replace(/\.(sql|py)$/i, '') });
            continue;
        }
        if (!isYaml(path) || isProjectFile(path))
            continue;
        const y = parseYaml(files[path]);
        if (!y.ok) {
            side.broken.set(path, y.reason);
            continue;
        }
        const models = own(y.value, 'models');
        if (models === undefined || models === null)
            continue;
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
            const model = { name: String(raw), root, file: path, def };
            const key = `${root}\u0000${model.name}`;
            const first = side.models.get(key);
            if (first)
                side.duplicates.set(key, [...(side.duplicates.get(key) ?? [first]), model]);
            else
                side.models.set(key, model);
        }
    }
    return side;
}
export function diffDbt(oldFiles, newFiles) {
    const old = read(oldFiles);
    const now = read(newFiles);
    const out = [];
    // Files that cannot be read. Broken in the same way in both revisions is not a change, also after a rename.
    const texts = (s, files) => new Set([...s.broken.keys()].map((p) => files[p]));
    const [oldTexts, newTexts] = [texts(old, oldFiles), texts(now, newFiles)];
    const badNow = [...now.broken].filter(([p]) => !oldTexts.has(newFiles[p]));
    const badOld = [...old.broken].filter(([p]) => !newTexts.has(oldFiles[p]) && !now.broken.has(p));
    for (const [p, why] of badNow)
        out.push(change('DBT902', p, '', `This YAML cannot be read: ${why}.`));
    for (const [p, why] of badOld)
        out.push(change('DBT902', p, '', `The old revision of this YAML cannot be read: ${why}.`));
    const matched = new Set();
    for (const [key, was] of old.models) {
        const here = old.roots.size === 0 && now.roots.size === 0 ? true : now.roots.has(was.root);
        let nextKey = now.models.has(key) ? key : undefined;
        if (nextKey === undefined && !here) {
            // The project folder itself moved.
            const moved = [...now.models].filter(([k, m]) => m.name === was.name && !old.models.has(k));
            if (moved.length === 1)
                nextKey = moved[0]?.[0];
        }
        if (nextKey !== undefined) {
            matched.add(nextKey);
            const next = now.models.get(nextKey);
            const [da, db] = [old.duplicates.get(key), now.duplicates.get(nextKey)];
            if (da || db) {
                if (canon((da ?? [was]).map((m) => m.def)) !== canon((db ?? [next]).map((m) => m.def))) {
                    out.push(change('DBT902', next.file, ptr('models', was.name), `Model ${show(was.name)} is described more than once, so its changes cannot be judged.`));
                }
            }
            else
                diffModel(was, next, out);
            continue;
        }
        if (now.broken.has(was.file) && newFiles[was.file] !== undefined)
            continue; // already reported as DBT902
        const stems = new Set([was.name]);
        const versions = own(was.def, 'versions');
        for (const v of Array.isArray(versions) ? versions : []) {
            stems.add(`${was.name}_v${String(own(v, 'v'))}`);
            const definedIn = own(v, 'defined_in');
            if (typeof definedIn === 'string')
                stems.add(definedIn);
        }
        const remains = now.code.some((c) => stems.has(c.stem) && (!here || c.root === was.root));
        const at = ptr('models', was.name);
        if (remains)
            out.push(change('DBT002', was.file, at, `Model ${show(was.name)} is no longer described in YAML; its file is still there.`));
        else
            out.push(change('DBT001', was.file, at, `Model ${show(was.name)} was removed, and no .sql or .py file with its name remains.`));
        if (remains && versions !== undefined)
            out.push(change('DBT900', was.file, `${at}/versions`, `The versions of model ${show(was.name)} are no longer described.`));
    }
    for (const [key, m] of now.models) {
        if (!matched.has(key))
            out.push(change('DBT011', m.file, ptr('models', m.name), `Model ${show(m.name)} was added.`));
    }
    return out;
}
function contractValue(def) {
    for (const c of [own(own(def, 'config'), 'contract'), own(def, 'contract')]) {
        const v = isObj(c) ? own(c, 'enforced') : c;
        if (v !== undefined && v !== null)
            return v;
    }
    return undefined;
}
function contract(def) {
    const v = contractValue(def);
    if (v === undefined)
        return 'absent';
    // A Jinja expression cannot be read here. Taking it as "on" never hides a breaking change.
    return isTrue(v) || isJinja(v) ? 'on' : 'off';
}
const isJinja = (v) => typeof v === 'string' && /\{[{%]/.test(v);
const isTrue = (v) => v === true || (typeof v === 'string' && /^(true|yes|on)$/i.test(v.trim()));
const isFalse = (v) => v === false || (typeof v === 'string' && /^(false|no|off)$/i.test(v.trim()));
/** Columns by name, and whatever under `columns` could not be read that way. */
function columns(def) {
    const cols = own(def, 'columns');
    const named = new Map();
    const odd = [];
    if (cols !== undefined && cols !== null && !Array.isArray(cols))
        odd.push(cols);
    for (const c of Array.isArray(cols) ? cols : []) {
        const name = own(c, 'name');
        if (!isObj(c) || name === undefined || name === null)
            odd.push(c);
        else {
            const before = named.get(String(name));
            if (before)
                odd.push(before);
            named.set(String(name), c);
        }
    }
    return { named, odd };
}
const filled = (v) => v !== undefined && v !== null;
function docs(def) {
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
const SYNONYMS = { dataset: 'schema', project: 'database', catalog: 'database', 'pre-hook': 'pre_hook', 'post-hook': 'post_hook' };
const LOCATION = new Set(['alias', 'schema', 'database']);
const HARMLESS = new Set([
    'materialized', 'docs', 'group', 'persist_docs', 'indexes', 'pre_hook', 'post_hook',
    'cluster_by', 'clustered_by', 'automatic_clustering', 'liquid_clustered_by', 'auto_liquid_cluster', 'buckets',
    'partition_by', 'partitioned_by',
]);
const ACCESS = ['private', 'protected', 'public'];
/** Settings from the top level and from `config`, where `config` wins. */
function settings(def, extraHandled) {
    const out = new Map();
    const config = own(def, 'config');
    const put = (key, value, at) => {
        if (!filled(value))
            return;
        const name = Object.hasOwn(SYNONYMS, key) ? SYNONYMS[key] : key;
        const before = out.get(name);
        const all = before && before.all !== canon(value) ? `${before.all}|${canon(value)}` : canon(value);
        out.set(name, { value, at, all });
    };
    for (const [k, v] of Object.entries(def))
        if (!TOP_HANDLED.has(k) && !extraHandled.includes(k))
            put(k, v, ptr(k));
    if (isObj(config)) {
        for (const [k, v] of Object.entries(config))
            if (!CONFIG_HANDLED.has(k))
                put(k, v, ptr('config', k));
    }
    else
        put('config', config, '/config');
    return out;
}
function diffSettings(was, now, what, model, handled, at, add) {
    const [a, b] = [settings(was, handled), settings(now, handled)];
    for (const key of new Set([...a.keys(), ...b.keys()])) {
        const [x, y] = [a.get(key), b.get(key)];
        if (x?.all === y?.all)
            continue;
        const where = at + (y ?? x).at;
        const went = `${key} of ${what} went from ${x ? show(x.value) : 'not stated'} to ${y ? show(y.value) : 'not stated'}`;
        const unknown = () => add('DBT901', where, `${went}. The tool cannot say what this means for readers.`);
        if (model === undefined || canon(x?.value) === canon(y?.value)) {
            unknown();
        }
        else if (LOCATION.has(key)) {
            // Without an alias, the name of the model is used.
            const name = (s) => canon(s?.value ?? (key === 'alias' ? model : undefined));
            if (name(x) !== name(y))
                add('DBT013', where, `${went}, so readers query a name that is no longer updated.`);
        }
        else if (key === 'enabled') {
            const state = (s) => (!s || isTrue(s.value) ? true : isFalse(s.value) ? false : undefined);
            const [p, q] = [state(x), state(y)];
            if (q === false && p !== false)
                add('DBT014', where, `${what} is now disabled, so it is no longer built.`);
            else if (p === false && q === true)
                add('DBT017', where, `${what} is now enabled.`);
            else if (p !== q || q === undefined)
                unknown();
        }
        else if (key === 'access') {
            const level = (s) => (s ? ACCESS.indexOf(String(s.value).toLowerCase()) : 1);
            const [p, q] = [level(x), level(y)];
            if (p < 0 || q < 0)
                unknown();
            else if (q < p)
                add('DBT015', where, `${went}${x ? '' : ' (dbt uses protected when nothing is stated)'}.`);
            else if (q > p)
                add('DBT017', where, `${went}.`);
        }
        else if (key === 'materialized' && String(y?.value).toLowerCase() === 'ephemeral') {
            add('DBT018', where, `${went}, so its table or view is no longer built.`);
        }
        else if (key === 'materialized' && (!y || isJinja(y.value))) {
            // dbt_project.yml or an expression decides now, and either can say ephemeral.
            unknown();
        }
        else if (HARMLESS.has(key))
            add('DBT017', where, `${went}.`);
        else
            unknown();
    }
}
function diffModel(was, now, out) {
    const at = ptr('models', now.name);
    const add = (rule, pointer, message) => void out.push(change(rule, now.file, at + pointer, message));
    const model = show(now.name);
    const same = (key) => canon(own(was.def, key) ?? undefined) === canon(own(now.def, key) ?? undefined);
    const versioned = filled(own(was.def, 'versions')) || filled(own(now.def, 'versions'));
    if (!same('versions'))
        add('DBT900', '/versions', `The versions block of model ${model} changed. The tool does not analyse versions.`);
    if (!same('latest_version')) {
        if (versioned)
            add('DBT900', '/latest_version', `latest_version of model ${model} changed, so an unpinned ref now reads another version.`);
        else
            add('DBT901', '/latest_version', `latest_version of model ${model} changed, but the model has no versions.`);
    }
    const [before, after] = [contract(was.def), contract(now.def)];
    if (before === 'on' && after !== 'on') {
        add('DBT007', '/config/contract', `The contract of model ${model} is no longer ${after === 'off' ? 'enforced' : 'stated as enforced here'}.`);
    }
    else if (before !== 'on' && after === 'on')
        add('DBT011', '/config/contract', `The contract of model ${model} is now enforced.`);
    else if (before !== after) {
        add('DBT901', '/config/contract', `The contract of model ${model} was ${before === 'off' ? 'stated as not enforced and is now not stated' : 'not stated and is now stated as not enforced'}. dbt_project.yml decides when nothing is stated, and the tool does not read it.`);
    }
    else if (before === 'on' && (isJinja(contractValue(was.def)) || isJinja(contractValue(now.def))) && canon(contractValue(was.def)) !== canon(contractValue(now.def))) {
        add('DBT901', '/config/contract', `The expression that enforces the contract of model ${model} changed.`);
    }
    const contractRest = (def) => canon([own(def, 'contract'), own(own(def, 'config'), 'contract')].filter(isObj).map((c) => Object.entries(c).filter(([k, v]) => k !== 'enforced' && filled(v))).flat().map(canon).sort());
    if (contractRest(was.def) !== contractRest(now.def))
        add('DBT901', '/config/contract', `A contract setting other than enforced changed on model ${model}.`);
    const enforced = before === 'on';
    const note = before === 'absent' ? 'contract: not stated here' : 'contract: stated as not enforced';
    const [docsA, docsB] = [docs(was.def), docs(now.def)];
    for (const what of Object.keys(docsA))
        if (docsA[what] !== docsB[what])
            add('DBT011', ptr(what), `The ${what} of model ${model} changed.`);
    diffSettings(was.def, now.def, `model ${model}`, now.name, [], '', add);
    const [{ named: ca, odd: oddA }, { named: cb, odd: oddB }] = [columns(was.def), columns(now.def)];
    if (canon(oddA) !== canon(oddB))
        add('DBT901', '/columns', `Columns of model ${model} that are repeated or have no name changed.`);
    for (const [name, a] of ca) {
        const here = ptr('columns', name);
        const b = cb.get(name);
        if (!b) {
            if (enforced)
                add('DBT003', here, `Column ${show(name)} was removed from model ${model}, whose contract was enforced.`);
            else
                add('DBT004', here, `Column ${show(name)} was removed from the YAML of model ${model} (${note}).`);
            continue;
        }
        const stated = (c) => (filled(own(c, 'data_type')) ? (typeof own(c, 'data_type') === 'object' ? canon(own(c, 'data_type')) : String(own(c, 'data_type'))) : '');
        const type = (c) => stated(c).trim().replace(/\s+/g, ' ').toLowerCase();
        const [x, y] = [type(a), type(b)];
        if (x !== y) {
            const text = `data_type of column ${show(name)} in model ${model} went from ${x ? show(stated(a)) : 'not stated'} to ${y ? show(stated(b)) : 'not stated'}`;
            if (enforced)
                add('DBT005', `${here}/data_type`, `${text}; the contract was enforced.`);
            else if (x === '')
                add('DBT011', `${here}/data_type`, `data_type of column ${show(name)} in model ${model} is now described as ${show(stated(b))}.`);
            else
                add('DBT006', `${here}/data_type`, `${text} (${note}).`);
        }
        else if (stated(a) !== stated(b))
            add('DBT011', `${here}/data_type`, `data_type of column ${show(name)} in model ${model} is the same type in another spelling, ${show(stated(b))}.`);
        const [da, db] = [docs(a), docs(b)];
        for (const what of Object.keys(da))
            if (da[what] !== db[what])
                add('DBT011', here + ptr(what), `The ${what} of column ${show(name)} in model ${model} changed.`);
        diffSettings(a, b, `column ${show(name)} in model ${model}`, undefined, ['data_type'], here, add);
        for (const key of ['contract', 'versions', 'latest_version', 'columns']) {
            if (canon(own(a, key) ?? undefined) !== canon(own(b, key) ?? undefined))
                add('DBT901', here + ptr(key), `${key} of column ${show(name)} in model ${model} changed.`);
        }
        if (canon(own(own(a, 'config'), 'contract') ?? undefined) !== canon(own(own(b, 'config'), 'contract') ?? undefined))
            add('DBT901', `${here}/config/contract`, `config.contract of column ${show(name)} in model ${model} changed.`);
    }
    for (const name of cb.keys())
        if (!ca.has(name))
            add('DBT011', ptr('columns', name), `Column ${show(name)} was added to model ${model}.`);
    diffChecks(was.def, now.def, ca, cb, add);
}
const LIMITS = ['where', 'severity', 'limit', 'warn_if', 'error_if', 'fail_calc', 'enabled'];
const CHECK_NOTES = ['description', 'meta', 'tags'];
const CHECK_SETTINGS = ['name', 'store_failures', 'store_failures_as', 'alias', 'schema', 'database', 'group', 'docs', 'warn_unenforced', 'warn_unsupported'];
const KNOWN = new Set(['not_null', 'unique', 'accepted_values']);
/** Tests, data_tests and constraints, from the model and its columns, in one shape. `odd` holds what cannot be read. */
function checks(def) {
    const list = [];
    const odd = [];
    const scan = (owner, column) => {
        for (const key of ['tests', 'data_tests', 'constraints']) {
            const entries = own(owner, key);
            if (filled(entries) && !Array.isArray(entries))
                odd.push([column, key, entries]);
            for (const entry of Array.isArray(entries) ? entries : []) {
                let kind;
                let args = {};
                if (typeof entry === 'string')
                    kind = entry;
                else if (!isObj(entry) || Object.keys(entry).length === 0) {
                    odd.push([column, key, entry]);
                    continue;
                }
                else if (key === 'constraints') {
                    kind = String(entry.type ?? '');
                    args = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'type'));
                }
                else if (filled(own(entry, 'test_name'))) {
                    kind = String(entry.test_name);
                    args = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== 'test_name'));
                }
                else {
                    kind = Object.keys(entry)[0];
                    const inner = entry[kind];
                    // Settings indented to the level of the test name belong to the test too.
                    args = Object.fromEntries([...Object.entries(entry).slice(1), ...(isObj(inner) ? Object.entries(inner) : filled(inner) ? [['', inner]] : [])]);
                }
                kind = kind.trim().replace(/^dbt\./, '').toLowerCase();
                const { config, arguments: named, ...rest } = args;
                const given = { ...rest, ...(isObj(named) ? named : filled(named) ? { arguments: named } : {}) };
                const setting = { ...(isObj(config) ? config : filled(config) ? { config } : {}) };
                for (const k of [...LIMITS, ...CHECK_NOTES, ...CHECK_SETTINGS]) {
                    if (!Object.hasOwn(given, k))
                        continue;
                    if (!Object.hasOwn(setting, k))
                        setting[k] = given[k];
                    delete given[k];
                }
                const take = (from, keys) => {
                    const got = {};
                    for (const k of keys) {
                        if (filled(own(from, k)))
                            got[k] = from[k];
                        delete from[k];
                    }
                    return got;
                };
                const limits = take(setting, LIMITS);
                const off = isFalse(limits.enabled);
                if (filled(limits.enabled) && (off || isTrue(limits.enabled)))
                    delete limits.enabled;
                if (String(limits.severity ?? '').toLowerCase() === 'error')
                    delete limits.severity;
                const notes = take(setting, CHECK_NOTES);
                const { columns: many, column_name: single } = take(given, ['columns', 'column_name']);
                const on = many ?? single;
                const cols = (on === undefined ? (column === undefined ? [] : [column]) : [on].flat().map((c) => (isObj(c) ? canon(c) : String(c)))).sort();
                const values = kind === 'accepted_values' ? [take(given, ['values']).values].flat().map((v) => (isObj(v) ? canon(v) : String(v))) : [];
                const isKnown = KNOWN.has(kind) || kind === 'primary_key';
                const left = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => filled(v)));
                const text = (o) => (Object.keys(o).length > 0 ? canon(o) : '');
                const base = {
                    kind,
                    cols,
                    core: isKnown ? '' : text(left(given)),
                    limits: text(limits),
                    values,
                    notes: text(notes),
                    extra: text(left(isKnown ? { ...setting, ...given } : setting)),
                    off,
                };
                if (kind === 'primary_key') {
                    for (const c of cols)
                        list.push({ ...base, kind: 'not_null', cols: [c] });
                    list.push({ ...base, kind: 'unique' });
                }
                else if (kind === 'not_null' && cols.length > 1)
                    for (const c of cols)
                        list.push({ ...base, cols: [c] });
                else
                    list.push(base);
            }
        }
    };
    scan(def, undefined);
    for (const [name, c] of columns(def).named)
        scan(c, name);
    return { list, odd: canon(odd) };
}
function diffChecks(was, now, ca, cb, addAny) {
    const [a, b] = [checks(was), checks(now)];
    if (a.odd !== b.odd)
        addAny('DBT901', '/tests', 'An entry under tests, data_tests or constraints that the tool cannot read changed.');
    const group = (list) => {
        const m = new Map();
        for (const c of list)
            m.set(canon([c.kind, c.cols]), [...(m.get(canon([c.kind, c.cols])) ?? []), c]);
        return m;
    };
    const [ga, gb] = [group(a.list), group(b.list)];
    for (const key of new Set([...ga.keys(), ...gb.keys()])) {
        const [allX, allY] = [ga.get(key) ?? [], gb.get(key) ?? []];
        if (canon(allX.map(canon).sort()) === canon(allY.map(canon).sort()))
            continue;
        const { kind, cols } = (allX[0] ?? allY[0]);
        // A removed or added column is reported once, as a column.
        const only = cols.length === 1 ? cols[0] : undefined;
        if (only !== undefined && ca.has(only) !== cb.has(only))
            continue;
        const at = only !== undefined && cb.has(only) ? ptr('columns', only, kind) : ptr(kind);
        const where = cols.length > 0 ? `${kind} on ${showList(cols)}` : kind;
        const rules = new Set();
        const add = (rule, message) => {
            rules.add(rule);
            addAny(rule, at, message);
        };
        const [x, y] = [allX.filter((c) => !c.off), allY.filter((c) => !c.off)];
        const loss = kind === 'accepted_values' ? 'DBT009' : KNOWN.has(kind) ? 'DBT008' : 'DBT016';
        const cores = (list) => {
            const m = new Map();
            for (const c of list)
                m.set(c.core, (m.get(c.core) ?? new Set()).add(c.limits));
            return m;
        };
        const [cx, cy] = [cores(x), cores(y)];
        const gone = [...cx.keys()].filter((c) => !cy.has(c));
        const fresh = [...cy.keys()].filter((c) => !cx.has(c));
        if (gone.length > 0)
            add(loss, fresh.length > 0 ? `Check ${where} no longer checks the same thing: its arguments changed.` : `Check ${where} was removed.`);
        // An edited check is a removed one, and not an addition.
        else if (fresh.length > 0)
            add('DBT012', `Check ${where} was added.`);
        for (const [core, sx] of cx) {
            const sy = cy.get(core);
            if (!sy)
                continue;
            if (!sy.has('') && [...sx].some((s) => !sy.has(s)))
                add(loss, `Check ${where} no longer applies as it did: its settings changed, for example where or severity.`);
            else if ([...sy].some((s) => !sx.has(s)))
                add('DBT012', sy.has('') ? `Check ${where} now applies in full.` : `Check ${where} was added with other settings.`);
        }
        if (kind === 'accepted_values' && x.length > 0 && y.length > 0) {
            const allowed = (list) => (list[0]?.values ?? []).filter((v) => list.every((c) => c.values.includes(v)));
            const [va, vb] = [allowed(x), allowed(y)];
            const gained = vb.filter((v) => !va.includes(v));
            const lost = va.filter((v) => !vb.includes(v));
            if (gained.length > 0)
                add('DBT009', `accepted_values on ${showList(cols)} now also allows ${showList(gained)}.`);
            if (lost.length > 0)
                add('DBT010', `accepted_values on ${showList(cols)} no longer allows ${showList(lost)}.`);
            if (canon([...va].sort()) === canon([...vb].sort()) && canon(va) !== canon(vb))
                rules.add('order');
        }
        if (x.length > 0 && y.length > 0) {
            const set = (list, f) => canon([...new Set(list.map((c) => c[f]))].sort());
            if (set(x, 'notes') !== set(y, 'notes'))
                add('DBT011', `The description, meta or tags of check ${where} changed.`);
            if (set(x, 'extra') !== set(y, 'extra'))
                add('DBT901', `A setting of check ${where} changed that the tool does not know the effect of, for example name or store_failures.`);
        }
        // Nothing above explains the difference, for example a disabled check that came or went.
        if (rules.size === 0)
            add('DBT901', `Check ${where} changed in a way the tool cannot judge.`);
    }
}
