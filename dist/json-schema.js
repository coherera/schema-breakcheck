import { posix } from 'node:path';
import { change, CLASS_ORDER, classFor } from './types.js';
import { disjoint, matches } from './pattern.js';
import { evaluatesKnown, isAnnotation, Prover } from './proof.js';
import { canon, deepEqual, isObj, own, ptr, show, showList } from './util.js';
const classOf = (f) => classFor(f.rule, f.proof, f.cls);
/** After these, everything the old schema accepted is still accepted. Not JS013: a format that is added or changed can reject. */
const WIDER = new Set(['JS002', 'JS004', 'JS006', 'JS008', 'JS010', 'JS012', 'JS015', 'JS017', 'JS018', 'JS019']);
const wider = (f) => WIDER.has(f.inner ?? f.rule) && ['safe', 'warning'].includes(classOf(f));
const COMBINATORS = ['allOf', 'anyOf', 'oneOf'];
/** Keywords whose subschemas judge the same value as the schema they stand in. */
const IN_PLACE = [...COMBINATORS, 'if', 'then', 'else', 'dependentSchemas', 'dependencies'];
const IDENTITY = new Set(['$schema', '$id', 'id', '$anchor', '$dynamicAnchor', '$recursiveAnchor', '$vocabulary']);
const DEFS = ['$defs', 'definitions'];
const SCHEMA_MAPS = new Set(['properties', 'patternProperties', 'dependentSchemas', 'dependencies', ...DEFS]);
const SCHEMA_LISTS = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems', 'items']);
const SCHEMA_VALUES = new Set([
    'items', 'additionalItems', 'additionalProperties', 'unevaluatedItems', 'unevaluatedProperties', 'propertyNames',
    'contains', 'not', 'if', 'then', 'else', 'contentSchema',
]);
/** Keywords that act together: when a `$ref` target and its siblings both use one group, they cannot be merged. */
const GROUPS = [
    ['properties', 'patternProperties', 'additionalProperties'],
    ['items', 'prefixItems', 'additionalItems'],
    ['contains', 'minContains', 'maxContains'],
    ['if', 'then', 'else'],
];
const LOWER = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties'];
const UPPER = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties'];
const ZERO_DEFAULT = new Set(['minLength', 'minItems', 'minProperties']);
const ATOMS = {
    null: ['null'],
    boolean: ['boolean'],
    object: ['object'],
    array: ['array'],
    string: ['string'],
    integer: ['integer'],
    number: ['integer', 'number that is not an integer'],
};
const ALL_ATOMS = new Set(Object.values(ATOMS).flat());
const MAX_FOUND = 5000;
function resolveUri(ref, base) {
    try {
        return new URL(ref, base).href.replace(/#.*$/s, '');
    }
    catch {
        return `${base}\u0000${ref}`;
    }
}
const isUrl = (s) => /^[a-z][a-z0-9+.-]*:/i.test(s);
const keyOf = (file) => (isUrl(file) ? file : posix.normalize(file));
function decode(s) {
    try {
        return decodeURIComponent(s);
    }
    catch {
        return s;
    }
}
/** Direct subschemas, by keyword. Never looks inside `enum`, `const`, `default` or unlisted keywords. */
function* subschemas(v, withDefs) {
    for (const [sub] of located(v, withDefs))
        yield sub;
}
/** The same, each with the keys that lead to it. */
function* located(v, withDefs) {
    if (!isObj(v))
        return;
    for (const [k, sub] of Object.entries(v)) {
        if (SCHEMA_MAPS.has(k) && isObj(sub)) {
            if (withDefs || !DEFS.includes(k))
                for (const [name, x] of Object.entries(sub))
                    yield [x, [k, name]];
        }
        else if (SCHEMA_LISTS.has(k) && Array.isArray(sub))
            for (const [i, x] of sub.entries())
                yield [x, [k, String(i)]];
        else if (SCHEMA_VALUES.has(k))
            yield [sub, [k]];
    }
}
/** The drafts in which `$id` names a schema and `id` says nothing. */
const MODERN = /draft-0[67]|draft\/(2019-09|2020-12|next)/;
class Side {
    finder;
    docs = new Map();
    rootDoc;
    /** Some schema read so far uses unevaluatedProperties or unevaluatedItems. */
    unevaluated = false;
    legacy = false;
    /** A schema read so far is of a draft before 6, or may be: it uses `id`, which names a schema there and says nothing in a later draft. */
    old = false;
    modern = false;
    constructor(schema, file, finder) {
        this.finder = finder;
        const dialect = String(own(schema, '$schema') ?? '');
        this.legacy = /draft-0[3-7]/.test(dialect);
        this.modern = MODERN.test(dialect);
        this.rootDoc = this.index(schema, file);
        this.docs.set(keyOf(file), this.rootDoc);
    }
    /** The context that applies inside `v`: an `$id` starts a new base. */
    enter(v, ctx) {
        if (ctx.root === v)
            return { v, ctx };
        let next = ctx;
        const dialect = own(v, '$schema');
        if (typeof dialect === 'string')
            next = { ...next, legacy: /draft-0[3-7]/.test(dialect) };
        const id = own(v, '$id');
        if (typeof id === 'string' && id !== '' && !id.startsWith('#') && !(next.legacy && typeof own(v, '$ref') === 'string')) {
            next = { ...next, base: resolveUri(id, ctx.base), root: v };
        }
        return { v, ctx: next };
    }
    fileBase(file) {
        if (isUrl(file))
            return file;
        return `repo:///${file.split('/').map(encodeURIComponent).join('/')}`;
    }
    index(schema, file) {
        const base = this.fileBase(file);
        const root = this.enter(schema, { side: this, file, base, root: undefined, legacy: this.legacy });
        if (root.ctx.root === undefined)
            root.ctx = { ...root.ctx, root: schema };
        const doc = { root, ids: new Map([[base, root]]), anchors: new Map() };
        const stack = [root];
        while (stack.length > 0) {
            const n = stack.pop();
            if (!isObj(n.v))
                continue;
            if (Object.hasOwn(n.v, 'unevaluatedProperties') || Object.hasOwn(n.v, 'unevaluatedItems'))
                this.unevaluated = true;
            if (/draft-0[1-5]/.test(String(own(n.v, '$schema') ?? '')) || (!this.modern && typeof own(n.v, 'id') === 'string'))
                this.old = true;
            if (n.ctx.root === n.v && !doc.ids.has(n.ctx.base))
                doc.ids.set(n.ctx.base, n);
            const id = own(n.v, '$id');
            for (const a of [own(n.v, '$anchor'), own(n.v, '$dynamicAnchor'), typeof id === 'string' && id.startsWith('#') ? id.slice(1) : undefined]) {
                if (typeof a === 'string' && a !== '')
                    doc.anchors.set(`${n.ctx.base}#${a}`, n);
            }
            for (const sub of subschemas(n.v, true))
                if (isObj(sub))
                    stack.push(this.enter(sub, n.ctx));
        }
        return doc;
    }
    load(path, from) {
        if (this.docs.has(path))
            return this.docs.get(path);
        let value;
        try {
            value = this.finder.resolve?.(path, from);
        }
        catch {
            value = undefined;
        }
        const doc = value === undefined ? undefined : this.index(value, path);
        this.docs.set(path, doc);
        return doc;
    }
    /** Where the target of a `$ref` may be: the file with that `$id`, the path next to this file, or the path from the top of the repository. */
    places(path, uri, ctx) {
        const out = [this.finder.find?.(uri), this.relative(path, ctx)];
        if (uri.startsWith('repo:///'))
            out.push(decode(uri.slice('repo:///'.length)));
        else if (!this.finder.find && isUrl(uri))
            out.push(uri);
        return [...new Set(out.filter((p) => p !== undefined && p !== ''))];
    }
    relative(path, ctx) {
        if (isUrl(path) || path.startsWith('/') || isUrl(ctx.file))
            return undefined;
        const file = posix.normalize(posix.join(posix.dirname(ctx.file), decode(path)));
        return file === '..' || file.startsWith('../') ? undefined : file;
    }
    /** Differs between the revisions when an unreadable target in the repository changed. Empty for an external one. */
    stamp(ref, ctx) {
        const path = ref.replace(/#.*$/s, '');
        if (path === '')
            return '';
        const uri = resolveUri(path, ctx.base);
        return this.finder.stamp?.(uri, this.relative(path, ctx) ?? (uri.startsWith('repo:///') ? decode(uri.slice('repo:///'.length)) : undefined)) ?? '';
    }
    resolve(ref, ctx) {
        const hash = ref.indexOf('#');
        const path = hash < 0 ? ref : ref.slice(0, hash);
        const fragment = decode(hash < 0 ? '' : ref.slice(hash + 1));
        let doc = this.docs.get(keyOf(ctx.file));
        let at = { v: ctx.root, ctx };
        if (path !== '') {
            const uri = resolveUri(path, ctx.base);
            at = doc?.ids.get(uri);
            if (!at) {
                for (const file of this.places(path, uri, ctx)) {
                    doc = this.load(file, ctx.file);
                    at = doc?.ids.get(uri) ?? doc?.root;
                    if (at)
                        break;
                }
            }
        }
        if (!at || fragment === '')
            return at;
        if (!fragment.startsWith('/'))
            return doc?.anchors.get(`${at.ctx.base}#${fragment}`);
        for (const raw of fragment.slice(1).split('/')) {
            const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
            const parent = at.v;
            let next;
            if (Array.isArray(parent))
                next = /^(0|[1-9]\d*)$/.test(key) ? parent[Number(key)] : undefined;
            else
                next = own(parent, key);
            if (next === undefined)
                return undefined;
            at = this.enter(next, at.ctx);
        }
        return at;
    }
}
/** A schema with its `$ref` followed. The target and its siblings are merged when that cannot change the meaning. */
function expand(node, seen = new Set()) {
    const { v, ctx } = node;
    if (v === true)
        return { kind: 'schema', kw: new Map(), ctx };
    if (v === false)
        return { kind: 'false' };
    if (!isObj(v))
        return { kind: 'bad' };
    const ref = v.$ref;
    const entries = Object.entries(v).filter(([k]) => !DEFS.includes(k) && !(k === '$ref' && typeof ref === 'string'));
    const kw = new Map(entries.map(([k, sub]) => [k, { v: sub, ctx }]));
    if (typeof ref !== 'string')
        return { kind: 'schema', kw, ctx };
    const target = ctx.side.resolve(ref, ctx);
    if (!target || seen.has(v))
        return { kind: 'unresolved', ref, stamp: target ? '' : ctx.side.stamp(ref, ctx), kw };
    seen.add(v);
    const to = expand(target, seen);
    const notes = [];
    const asserts = [];
    for (const e of kw)
        (isAnnotation(e[0]) || IDENTITY.has(e[0]) ? notes : asserts).push(e);
    const assertObj = Object.fromEntries(asserts.map(([k, n]) => [k, n.v]));
    if (to.kind === 'bad')
        return to;
    if (asserts.length > 0 && !ctx.legacy && !(to.kind === 'schema' && mergeable(to.kw, asserts))) {
        return { kind: 'split', target, siblings: siblingNode(node) };
    }
    if (to.kind === 'false')
        return to;
    if (to.kind === 'split')
        return to;
    const merged = new Map([...to.kw].filter(([k]) => !IDENTITY.has(k)));
    for (const [k, n] of notes)
        merged.set(k, n);
    if (!ctx.legacy || to.kind === 'unresolved')
        for (const [k, n] of asserts)
            merged.set(k, n);
    if (to.kind === 'unresolved')
        return { kind: 'unresolved', ref: to.ref, stamp: to.stamp, kw: merged };
    const ignored = ctx.legacy && asserts.length > 0 ? { ...assertObj, ...(to.ignored ? { $ref: to.ignored } : {}) } : to.ignored;
    return { kind: 'schema', kw: merged, ctx, ...(ignored ? { ignored } : {}) };
}
function mergeable(target, siblings) {
    const names = siblings.map(([k]) => k);
    if ([...target.keys(), ...names].some((k) => k.startsWith('unevaluated')))
        return false;
    if (names.some((k) => target.has(k)))
        return false;
    return !GROUPS.some((g) => names.some((k) => g.includes(k)) && g.some((k) => target.has(k)));
}
/** What stands next to a `$ref`, as a schema of its own. */
const siblingCache = new WeakMap();
/** From such a schema back to the one that has the `$ref`. */
const besideRef = new WeakMap();
function siblingNode(node) {
    const v = node.v;
    let rest = siblingCache.get(v);
    if (!rest) {
        rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== '$ref' && !DEFS.includes(k)));
        siblingCache.set(v, rest);
        besideRef.set(rest, v);
    }
    return { v: rest, ctx: node.ctx };
}
/**
 * Does nothing but its own `properties`, `items` and the like say what this schema has evaluated? Then what is left for
 * unevaluatedProperties and unevaluatedItems is known, and they can be compared like additionalProperties and items.
 * Never in draft 7: it does not have these keywords, and only some validators apply them there.
 */
function standsAlone(node) {
    const n = node.ctx.side.enter(node.v, node.ctx);
    const e = expand(n);
    return !n.ctx.legacy && e.kind === 'schema' && !(isObj(n.v) && besideRef.has(n.v)) && [...e.kw.keys()].every(evaluatesKnown);
}
/** The objects of the file that this schema is written in: where a property that is added to it can have been added. */
function sites(node) {
    const beside = isObj(node.v) ? besideRef.get(node.v) : undefined;
    if (beside)
        return [beside];
    const chain = [];
    let n = node;
    while (n && !chain.includes(n.v)) {
        n = n.ctx.side.enter(n.v, n.ctx);
        chain.push(n.v);
        const ref = own(n.v, '$ref');
        n = typeof ref === 'string' ? n.ctx.side.resolve(ref, n.ctx) : undefined;
    }
    const declaring = chain.filter((v) => own(v, 'properties') !== undefined);
    return declaring.length > 0 ? declaring : chain;
}
class Differ {
    prover;
    constructor(prover) {
        this.prover = prover;
    }
    ids = new Map();
    cache = new Map();
    active = new Set();
    /** Pairs `same` has settled, so each part of a large schema is walked once and not once per `anyOf`. */
    equal = new Set();
    unequal = new Set();
    /** The same, with annotations left out. */
    equalLoose = new Set();
    unequalLoose = new Set();
    pair(a, b) {
        const id = (v) => {
            const known = this.ids.get(v);
            if (known !== undefined)
                return known;
            this.ids.set(v, this.ids.size);
            return this.ids.size - 1;
        };
        return `${id(a)}:${id(b)}`;
    }
    /** Pointers in the result are relative to this place. Recursion through `$ref` ends at a pair already being compared. */
    diff(old, now) {
        const o = old.ctx.side.enter(old.v, old.ctx);
        const n = now.ctx.side.enter(now.v, now.ctx);
        const key = this.pair(o.v, n.v);
        const known = this.cache.get(key);
        if (known)
            return known;
        if (this.active.has(key))
            return [];
        this.active.add(key);
        let out = this.compare(o, n);
        this.active.delete(key);
        if (out.length > MAX_FOUND) {
            const rank = (f) => CLASS_ORDER.indexOf(classOf(f));
            out = [...out].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_FOUND);
            out.push({ rule: 'JS900', pointer: '', message: `More than ${MAX_FOUND} changes here; the rest are not listed.` });
        }
        this.cache.set(key, out);
        return out;
    }
    compare(o, n) {
        const a = expand(o);
        const b = expand(n);
        if (a.kind === 'bad' || b.kind === 'bad') {
            return deepEqual(o.v, n.v) ? [] : [{ rule: 'JS900', pointer: '', message: 'This is not a JSON Schema in one of the revisions, so the change cannot be judged.' }];
        }
        if (a.kind === 'split' || b.kind === 'split') {
            if (this.equals(o, n))
                return [];
            if (a.kind === 'split' && b.kind === 'split')
                return [...this.diff(a.target, b.target), ...this.diff(a.siblings, b.siblings)];
            return [{ rule: 'JS900', pointer: '', message: 'Keywords next to a $ref overlap with the schema it points to, so the change cannot be judged.' }];
        }
        if (a.kind === 'unresolved' || b.kind === 'unresolved') {
            if (a.kind === 'unresolved' && b.kind === 'unresolved') {
                const out = this.keywords(a.kw, b.kw, false, sites(o));
                if (a.ref !== b.ref)
                    out.unshift({ rule: 'JS901', pointer: '/$ref', message: `$ref changed from ${show(a.ref)} to ${show(b.ref)}; neither can be resolved inside the repository.` });
                else if (a.stamp !== b.stamp)
                    out.unshift({ rule: 'JS901', pointer: '/$ref', message: `$ref ${show(a.ref)} points to something in the repository that changed. The tool cannot use it: it cannot be read, its name differs in upper and lower case, or several files have this $id.` });
                return out;
            }
            const [ref, which] = a.kind === 'unresolved' ? [a.ref, 'old'] : [b.ref, 'new'];
            return [{ rule: 'JS901', pointer: '/$ref', message: `$ref ${show(ref)} cannot be resolved inside the repository in the ${which} revision, so the two cannot be compared.` }];
        }
        if (a.kind === 'false' || b.kind === 'false') {
            if (a.kind === b.kind)
                return [];
            return b.kind === 'false'
                ? [{ rule: 'JS005', pointer: '', message: 'The schema is now `false`: no value is allowed here.' }]
                : [{ rule: 'JS006', pointer: '', message: 'The schema was `false` (no value allowed) and now allows values.' }];
        }
        const out = this.keywords(a.kw, b.kw, standsAlone(o), sites(o));
        if (!this.equals({ v: a.ignored ?? {}, ctx: a.ctx }, { v: b.ignored ?? {}, ctx: b.ctx })) {
            out.push({ rule: 'JS900', pointer: '', message: 'Keywords next to a $ref changed. Draft 7 says to ignore them, but some validators apply them.' });
        }
        return out;
    }
    /** anyOf, oneOf and allOf: JS019, JS020, or else JS900. A string is what stands in the way in the one branch that changed. */
    combinator(k, x, y) {
        if (!x || !y || !Array.isArray(x.v) || !Array.isArray(y.v) || x.v.length === 0)
            return undefined;
        const branches = (n) => n.v.map((v) => ({ v, ctx: n.ctx }));
        const [a, b] = [branches(x), branches(y)];
        // The order of the branches means nothing. Pair up the equal ones, first those in the same place.
        const free = (n) => n.map((_, i) => i).filter((i) => !(a[i] && b[i] && this.equals(a[i], b[i])));
        const [left, right] = [free(a), free(b)];
        if (left.length * right.length > 10_000)
            return undefined;
        for (const i of [...left]) {
            const j = right.findIndex((r) => this.equals(a[i], b[r]));
            if (j < 0)
                continue;
            right.splice(j, 1);
            left.splice(left.indexOf(i), 1);
        }
        if (left.length === 0 && right.length === 0)
            return [];
        if (k === 'anyOf' && left.length === 0)
            return [{ rule: 'JS019', pointer: '', message: `${right.length} branch(es) added to anyOf; more values are allowed now.` }];
        const [i] = left;
        if (i === undefined || a.length !== b.length || left.length !== 1 || right[0] !== i)
            return undefined;
        const [was, now] = [a[i], b[i]];
        // In oneOf a branch that accepts more can make a value match twice, so nothing but annotations may differ.
        if (k === 'oneOf' && !this.equals(was, now, undefined, true))
            return undefined;
        const found = this.diff(was, now);
        const blocks = found.find((f) => classOf(f) === 'breaking' || classOf(f) === 'unknown' || (k === 'oneOf' && (f.inner ?? f.rule) !== 'JS017'));
        if (blocks)
            return `Branch ${i}: ${blocks.message}`;
        return found.map((f) => ({ ...f, rule: 'JS020', inner: f.inner ?? f.rule, cls: classOf(f), pointer: `/${i}${f.pointer}` }));
    }
    /** Takes out what moved between this schema and its combinators, and reports it as unknown. */
    moves(a, b, add) {
        const changed = COMBINATORS.filter((k) => (a.has(k) || b.has(k)) && !(a.has(k) && b.has(k) && this.equals(a.get(k), b.get(k), k)));
        if (changed.length === 0)
            return [new Map(a), new Map(b)];
        const inside = (m) => closure(changed.flatMap((k) => { const n = m.get(k); return n && Array.isArray(n.v) ? n.v.map((v) => ({ v, ctx: n.ctx })) : []; }));
        const [ia, ib] = [inside(a), inside(b)];
        const [na, nb] = [new Map(a), new Map(b)];
        /** Gone from one place while more branches have it in the other. */
        const moved = (inA, inB, has) => {
            if (inA === inB)
                return false;
            const [ca, cb] = [ia.filter(has).length, ib.filter(has).length];
            return inA ? cb > ca : ca > cb;
        };
        const say = (what, at, into) => add('JS900', at, `${what} moved ${into ? 'into' : 'out of'} ${changed.join(', ')}. The tool cannot say whether the result accepts the same data.`);
        for (const k of new Set([...a.keys(), ...b.keys()])) {
            if (IN_PLACE.includes(k) || isAnnotation(k) || IDENTITY.has(k))
                continue;
            if (!moved(a.has(k), b.has(k), (m) => m.has(k)))
                continue;
            say(k, ptr(k), a.has(k));
            na.delete(k);
            nb.delete(k);
        }
        const [pa, pb] = [na.get('properties'), nb.get('properties')];
        if (pa && pb && isObj(pa.v) && isObj(pb.v)) {
            const [va, vb] = [{ ...pa.v }, { ...pb.v }];
            for (const name of new Set([...Object.keys(va), ...Object.keys(vb)])) {
                const inA = Object.hasOwn(va, name);
                if (!moved(inA, Object.hasOwn(vb, name), (m) => own(m.get('properties')?.v, name) !== undefined))
                    continue;
                say(`Property ${show(name)}`, ptr('properties', name), inA);
                delete va[name];
                delete vb[name];
            }
            na.set('properties', { v: va, ctx: pa.ctx });
            nb.set('properties', { v: vb, ctx: pb.ctx });
        }
        const [ra, rb] = [na.get('required'), nb.get('required')];
        const [sa, sb] = [names(ra?.v), names(rb?.v)];
        if (ra && rb && sa && sb) {
            for (const name of new Set([...sa, ...sb])) {
                if (!moved(sa.has(name), sb.has(name), (m) => names(m.get('required')?.v)?.has(name) ?? false))
                    continue;
                say(`Required name ${show(name)}`, '/required', sa.has(name));
                sa.delete(name);
                sb.delete(name);
            }
            na.set('required', { v: [...sa], ctx: ra.ctx });
            nb.set('required', { v: [...sb], ctx: rb.ctx });
        }
        return [na, nb];
    }
    /** `alone`: see standsAlone, for the old schema. `where`: see sites, for the old schema. */
    keywords(allA, allB, alone, where) {
        const out = [];
        const add = (rule, pointer, message) => void out.push({ rule, pointer, message });
        const nest = (at, found) => {
            for (const f of found)
                out.push({ ...f, pointer: at + f.pointer });
        };
        const val = (m, k) => m.get(k)?.v;
        const [a, b] = this.moves(allA, allB, add);
        // One revision says const and the other enum: a const is an enum with one value.
        const form = (m) => `${m.has('const')} ${m.has('enum')}`;
        if (form(a) !== form(b)) {
            for (const [m, other] of [[a, b], [b, a]]) {
                const c = m.get('const');
                if (!c || m.has('enum') || !other.has('enum') || other.has('const'))
                    continue;
                m.set('enum', { v: [c.v], ctx: c.ctx });
                m.delete('const');
            }
        }
        /** Without this keyword, unevaluatedProperties or unevaluatedItems somewhere above may now judge what it covered. */
        const uncovered = (at, what) => {
            const sides = [...a.values(), ...b.values()].map((n) => n.ctx.side);
            if (sides.some((x) => x.unevaluated))
                add('JS900', at, `${what} was removed. The schema also uses unevaluatedProperties or unevaluatedItems, which may now reject what it covered.`);
        };
        const odd = (k, detail) => {
            const [x, y] = [a.get(k), b.get(k)];
            if (!x && !y)
                return;
            if (x && y && this.equals(x, y, k))
                return;
            add('JS900', ptr(k), `${show(k)} was ${!x ? 'added' : !y ? 'removed' : 'changed'}. ${detail ? `The tool cannot say whether this breaks anything. ${detail}` : 'The tool does not analyse this, so it cannot say whether the change breaks anything.'}`);
        };
        /** Keywords that were compared to the end: when nothing is reported about one, it means the same in both. */
        const settled = new Set();
        const done = new Set();
        const take = (...ks) => ks.forEach((k) => done.add(k));
        // type
        take('type');
        const ta = atoms(val(a, 'type'));
        const tb = atoms(val(b, 'type'));
        if (!ta || !tb)
            odd('type');
        else {
            const lost = [...ta].filter((t) => !tb.has(t));
            const gained = [...tb].filter((t) => !ta.has(t));
            const from = a.has('type') ? show(val(a, 'type')) : 'any type';
            const to = b.has('type') ? show(val(b, 'type')) : 'any type';
            if (lost.length > 0)
                add('JS005', '/type', `Allowed type went from ${from} to ${to}; no longer allowed: ${lost.join(', ')}.`);
            else if (gained.length > 0)
                add('JS006', '/type', `Allowed type went from ${from} to ${to}; newly allowed: ${gained.join(', ')}.`);
            settled.add('type');
        }
        // enum, const
        take('enum', 'const');
        const ea = val(a, 'enum');
        const eb = val(b, 'enum');
        if ((ea !== undefined && !Array.isArray(ea)) || (eb !== undefined && !Array.isArray(eb)))
            odd('enum');
        else if (ea && !eb)
            add('JS008', '/enum', `enum was removed (it allowed ${showList(ea)}).`);
        else if (!ea && eb)
            add('JS007', '/enum', `enum was added; only ${showList(eb)} allowed now.`);
        else if (ea && eb) {
            const [sa, sb] = [new Set(ea.map(canon)), new Set(eb.map(canon))];
            const lost = ea.filter((x) => !sb.has(canon(x)));
            const gained = eb.filter((x) => !sa.has(canon(x)));
            if (lost.length > 0)
                add('JS007', '/enum', `enum no longer allows ${showList(lost)}.`);
            if (gained.length > 0)
                add('JS008', '/enum', `enum now also allows ${showList(gained)}.`);
            settled.add('enum');
        }
        if (a.has('const') && !b.has('const'))
            add('JS008', '/const', `const ${show(val(a, 'const'))} was removed.`);
        else if (!a.has('const') && b.has('const'))
            add('JS007', '/const', `const ${show(val(b, 'const'))} was added.`);
        else if (!deepEqual(val(a, 'const'), val(b, 'const')))
            add('JS007', '/const', `const changed from ${show(val(a, 'const'))} to ${show(val(b, 'const'))}.`);
        // limits
        for (const end of ['Minimum', 'Maximum']) {
            const ex = `exclusive${end}`;
            const limit = end.toLowerCase();
            if (typeof val(a, ex) !== 'boolean' && typeof val(b, ex) !== 'boolean')
                continue;
            take(ex, limit);
            if (!deepEqual(val(a, ex), val(b, ex)) || !deepEqual(val(a, limit), val(b, limit))) {
                add('JS903', ptr(ex), `${ex} is written as a boolean (draft 4) and it or ${limit} changed.`);
            }
            settled.add(limit);
        }
        for (const k of [...LOWER, ...UPPER]) {
            if (done.has(k))
                continue;
            take(k);
            const zero = ZERO_DEFAULT.has(k) ? 0 : undefined;
            const [x, y] = [val(a, k) ?? zero, val(b, k) ?? zero];
            if (x === y) {
                settled.add(k);
                continue;
            }
            if ((x !== undefined && typeof x !== 'number') || (y !== undefined && typeof y !== 'number'))
                odd(k);
            else if (x === undefined || !a.has(k))
                add('JS009', ptr(k), `${k} ${show(y)} was added.`);
            else if (y === undefined || !b.has(k))
                add('JS010', ptr(k), `${k} ${show(x)} was removed.`);
            else {
                const tighter = LOWER.includes(k) ? y > x : y < x;
                add(tighter ? 'JS009' : 'JS010', ptr(k), `${k} was ${tighter ? 'tightened' : 'loosened'} from ${x} to ${y}.`);
            }
        }
        take('uniqueItems');
        const [ua, ub] = [val(a, 'uniqueItems') ?? false, val(b, 'uniqueItems') ?? false];
        if (typeof ua !== 'boolean' || typeof ub !== 'boolean')
            odd('uniqueItems');
        else if (ua === ub)
            settled.add('uniqueItems');
        else
            add(ub ? 'JS009' : 'JS010', '/uniqueItems', `uniqueItems was turned ${ub ? 'on' : 'off'}.`);
        // pattern, multipleOf, format
        for (const k of ['pattern', 'multipleOf']) {
            take(k);
            if (a.has(k) && !b.has(k))
                add('JS012', ptr(k), `${k} ${show(val(a, k))} was removed.`);
            else if (!a.has(k) && b.has(k))
                add('JS011', ptr(k), `${k} ${show(val(b, k))} was added.`);
            else if (!deepEqual(val(a, k), val(b, k)))
                add('JS011', ptr(k), `${k} changed from ${show(val(a, k))} to ${show(val(b, k))}.`);
        }
        take('format');
        if (!deepEqual(val(a, 'format'), val(b, 'format'))) {
            const [x, y] = [val(a, 'format'), val(b, 'format')];
            add('JS013', '/format', x === undefined ? `format ${show(y)} was added.` : y === undefined ? `format ${show(x)} was removed.` : `format changed from ${show(x)} to ${show(y)}.`);
        }
        // required
        take('required');
        const ra = names(val(a, 'required'));
        const rb = names(val(b, 'required'));
        if (!ra || !rb)
            odd('required');
        else {
            for (const name of rb)
                if (!ra.has(name))
                    add('JS003', '/required', `${show(name)} is now required.`);
            for (const name of ra)
                if (!rb.has(name))
                    add('JS004', '/required', `${show(name)} is no longer required.`);
            settled.add('required');
        }
        // additionalProperties
        take('additionalProperties');
        // Without additionalProperties, unevaluatedProperties judges the names nothing else covers.
        const rest = a.get('additionalProperties') ?? (alone ? a.get('unevaluatedProperties') : undefined);
        const covered = openness(rest);
        const takesOver = b.has('additionalProperties') && !a.has('additionalProperties') && openness(a.get('unevaluatedProperties')) !== 'open';
        const before = takesOver ? rest : a.get('additionalProperties');
        const pa = openness(before);
        const pb = openness(b.get('additionalProperties'));
        if (pa === 'bad' || pb === 'bad' || (takesOver && !alone))
            odd('additionalProperties');
        else if (pa !== pb) {
            const tighter = pb === 'closed' || pa === 'open';
            const says = { open: 'any extra property', schema: 'extra properties that match a schema', closed: 'no extra properties' };
            add(tighter ? 'JS014' : 'JS015', '/additionalProperties', `additionalProperties went from allowing ${says[pa]} to allowing ${says[pb]}.`);
        }
        else if (pa !== 'closed') {
            nest('/additionalProperties', this.diff(before ?? ANY, b.get('additionalProperties') ?? ANY));
            settled.add('additionalProperties');
        }
        else
            settled.add('additionalProperties');
        if (a.has('additionalProperties') && !b.has('additionalProperties') && pa !== 'closed')
            uncovered('/additionalProperties', 'additionalProperties');
        // patternProperties
        take('patternProperties');
        const [qa, qb] = [a.get('patternProperties'), b.get('patternProperties')];
        const patterns = qa && isObj(qa.v) ? Object.entries(qa.v).map(([k, v]) => [k, { v, ctx: qa.ctx }]) : [];
        if ((qa && !isObj(qa.v)) || (qb && !isObj(qb.v)))
            odd('patternProperties');
        else {
            const later = (qb?.v ?? {});
            for (const [pattern, was] of patterns) {
                const at = ptr('patternProperties', pattern);
                if (Object.hasOwn(later, pattern))
                    nest(at, this.diff(was, { v: later[pattern], ctx: qb.ctx }));
                else {
                    const open = pb === 'open';
                    out.push({ rule: 'JS018', cls: open ? 'warning' : 'breaking', pointer: at, message: `Pattern ${show(pattern)} was removed from patternProperties${open ? '' : '; additionalProperties now applies to the names it covered'}.` });
                    uncovered(at, `Pattern ${show(pattern)}`);
                }
            }
            for (const pattern of Object.keys(later)) {
                if (patterns.some(([p]) => p === pattern))
                    continue;
                const declared = isObj(val(a, 'properties')) ? Object.keys(val(a, 'properties')) : [];
                const fresh = covered === 'closed' && declared.every((name) => matches(pattern, name) === false) && patterns.every(([p]) => disjoint(p, pattern));
                out.push({ rule: 'JS018', cls: fresh ? 'warning' : 'breaking', pointer: ptr('patternProperties', pattern), message: `Pattern ${show(pattern)} was added to patternProperties; ${fresh ? 'names that match it were not allowed before' : 'names that match it are now constrained'}.` });
            }
            settled.add('patternProperties');
        }
        // properties
        take('properties');
        const [oa, ob] = [a.get('properties'), b.get('properties')];
        if ((oa && !isObj(oa.v)) || (ob && !isObj(ob.v)))
            odd('properties');
        else {
            const [ma, mb] = [(oa?.v ?? {}), (ob?.v ?? {})];
            for (const name of Object.keys(ma)) {
                const at = ptr('properties', name);
                const was = { v: ma[name], ctx: oa.ctx };
                if (!Object.hasOwn(mb, name))
                    add('JS001', at, `Property ${show(name)} was removed.`);
                else
                    nest(at, this.diff(was, { v: mb[name], ctx: ob.ctx }));
            }
            for (const name of Object.keys(mb)) {
                if (Object.hasOwn(ma, name))
                    continue;
                const at = ptr('properties', name);
                const node = { v: mb[name], ctx: ob.ctx };
                // What the value under this name had to satisfy before: the patterns that match it, or else the schema for the names nothing covers.
                const known = patterns.filter(([p]) => matches(p, name) === true).map(([, was]) => was);
                const unsure = patterns.find(([p]) => matches(p, name) === undefined);
                if (unsure) {
                    add('JS900', at, `Property ${show(name)} was added. The tool does not run the pattern ${show(unsure[0])} in patternProperties, so it cannot tell whether that covered the property before.`);
                    continue;
                }
                const was = known.length > 0 ? known : covered === 'schema' || covered === 'bad' ? [rest] : covered === 'open' && ra?.has(name) ? [ANY] : [];
                const compared = was.map((w) => this.diff(w, node));
                const fits = compared.find((found) => found.every(wider));
                if (compared.length > 0 && !fits) {
                    const judge = known.length > 0 ? 'A pattern in patternProperties' : covered === 'open' ? 'required' : `${a.has('additionalProperties') ? 'additionalProperties' : 'unevaluatedProperties'}`;
                    const least = compared.find((found) => !found.some((f) => classOf(f) === 'breaking' || classOf(f) === 'unknown')) ?? compared[0];
                    nest(at, least.map((f) => ({ ...f, message: `Property ${show(name)} was added. ${judge} already said something about it. Compared with that: ${f.message}` })));
                    continue;
                }
                if (fits && known.length === 0)
                    nest(at, fits);
                if (was.length === 0 && covered !== 'closed' && expand(node.ctx.side.enter(node.v, node.ctx)).kind === 'false') {
                    add('JS005', at, `Property ${show(name)} was added as \`false\`: it may no longer be sent.`);
                    continue;
                }
                if (rb?.has(name) && !ra?.has(name))
                    continue; // JS003 says it
                const answers = where.map((site) => this.prover.added(site, name, was.length > 0 ? 'included' : covered === 'closed' ? 'closed' : 'open'));
                const no = answers.find((x) => 'why' in x);
                const [yes] = answers;
                if (no && 'why' in no)
                    add('JS900', at, `Property ${show(name)} was added. ${no.why}. Data that was valid may now be rejected.`);
                else if (yes && 'proof' in yes) {
                    if (!rb?.has(name))
                        out.push({ rule: 'JS002', pointer: at, message: `Optional property ${show(name)} was added.`, proof: fits?.some((f) => f.proof === 'convention') ? 'convention' : yes.proof });
                }
                else
                    add('JS900', at, `Property ${show(name)} was added, and the tool has no proof that this is safe.`);
            }
            settled.add('properties');
        }
        // items
        take('items');
        const [ia, ib] = [a.get('items'), b.get('items')];
        if (Array.isArray(ia?.v) || Array.isArray(ib?.v))
            odd('items');
        else if (!ia && ib && openness(a.get('unevaluatedItems')) !== 'open') {
            // unevaluatedItems judged these items before, except those that contains matched in 2020-12.
            if (alone && !a.has('contains')) {
                nest('/items', this.diff(a.get('unevaluatedItems'), ib));
                settled.add('items');
            }
            else
                odd('items');
        }
        else if (ia || ib) {
            nest('/items', this.diff(ia ?? ANY, ib ?? ANY));
            if (!ib)
                uncovered('/items', 'items');
            settled.add('items');
        }
        for (const k of COMBINATORS) {
            take(k);
            const found = this.combinator(k, a.get(k), b.get(k));
            if (Array.isArray(found)) {
                nest(ptr(k), found);
                settled.add(k);
            }
            else
                odd(k, found);
        }
        for (const k of new Set([...a.keys(), ...b.keys()])) {
            if (!isAnnotation(k))
                continue;
            take(k);
            if (a.has(k) !== b.has(k) || !deepEqual(val(a, k), val(b, k)))
                out.push({ rule: 'JS017', pointer: ptr(k), message: `${k} was ${!a.has(k) ? 'added' : !b.has(k) ? 'removed' : 'changed'}.`, proof: 'annotation' });
        }
        for (const k of new Set([...a.keys(), ...b.keys()]))
            if (!done.has(k) && !(DYNAMIC.includes(k) && val(a, k) === val(b, k)))
                odd(k);
        for (const k of DYNAMIC) {
            const [x, y] = [a.get(k), b.get(k)];
            if (!x || !y || x.v !== y.v)
                continue;
            // Back to the whole schema, which is compared where it stands. Here, what accepts more there accepts more too.
            if (x.v === '#' && [x, y].every((n) => n.ctx.root === n.ctx.side.rootDoc.root.v)) {
                settled.add(k);
                continue;
            }
            // Compared like a $ref to the same target, which may be a file that changed.
            const asRef = (n) => ({ v: { $ref: n.v }, ctx: n.ctx });
            if (this.equals(asRef(x), asRef(y), undefined, true))
                settled.add(k);
            else
                add('JS900', ptr(k), `What ${k} ${show(x.v)} points to changed.`);
        }
        // Silence says "no change", so it needs a reason too.
        for (const k of new Set([...a.keys(), ...b.keys()])) {
            const [x, y] = [a.get(k), b.get(k)];
            if (settled.has(k) || (x && y && this.equals(x, y, k)) || out.some((f) => f.pointer === ptr(k) || f.pointer.startsWith(`${ptr(k)}/`)))
                continue;
            add('JS900', ptr(k), `${show(k)} changed, and the tool has no proof that it means the same.`);
        }
        return out;
    }
    /**
     * Deep equality with every `$ref` followed, so a changed definition behind `allOf` is not missed.
     * A loop over the pairs still to compare, not recursion: large schemas link thousands of definitions.
     */
    equals(x, y, keyword, loose = false) {
        const [equal, unequal] = loose ? [this.equalLoose, this.unequalLoose] : [this.equal, this.unequal];
        const todo = [];
        const parents = new Map();
        let current;
        const later = (a, b) => {
            todo.push({ a, b, parent: current });
            return true;
        };
        let ok = keyword === undefined ? later(x, y) : this.sameKeyword(keyword, x, y, later);
        while (ok && todo.length > 0) {
            const next = todo.pop();
            const a = follow(next.a, loose);
            const b = follow(next.b, loose);
            if (!a || !b) {
                ok = a === b;
                current = next.parent;
                continue;
            }
            const key = this.pair(a.v, b.v);
            if (equal.has(key) || parents.has(key))
                continue;
            parents.set(key, next.parent);
            current = key;
            ok = !unequal.has(key) && this.sameNode(a, b, later, loose);
        }
        // All pairs were compared without a difference, so all of them are equal. Otherwise whatever led to the difference is not.
        if (ok)
            for (const key of parents.keys())
                equal.add(key);
        else
            for (let key = current; key !== undefined; key = parents.get(key))
                unequal.add(key);
        return ok;
    }
    fileSame;
    sameFile(x, y) {
        return (this.fileSame ??= canon(x.rootDoc.root.v) === canon(y.rootDoc.root.v));
    }
    /** Compares one level and leaves the subschemas for `later`. */
    sameNode(a, b, later, loose) {
        const [ra, rb] = [own(a.v, '$ref'), own(b.v, '$ref')];
        if (typeof ra === 'string' || typeof rb === 'string') {
            if (typeof ra !== 'string' || typeof rb !== 'string')
                return false;
            const ta = a.ctx.side.resolve(ra, a.ctx);
            const tb = b.ctx.side.resolve(rb, b.ctx);
            if (ta && tb)
                later(ta, tb);
            else if (ta || tb || ra !== rb || a.ctx.side.stamp(ra, a.ctx) !== b.ctx.side.stamp(rb, b.ctx))
                return false;
        }
        else if (!isObj(a.v) || !isObj(b.v) || !deepEqual(ra, rb))
            return deepEqual(a.v, b.v);
        const [va, vb] = [constForm(a.v), constForm(b.v)];
        const [ka, kb] = [besidesRef(va, loose), besidesRef(vb, loose)];
        return ka.length === kb.length && ka.every((k) => Object.hasOwn(vb, k) && this.sameKeyword(k, { v: va[k], ctx: a.ctx }, { v: vb[k], ctx: b.ctx }, later));
    }
    sameKeyword(k, x, y, later) {
        const [a, b] = [x.v, y.v];
        if (DYNAMIC.includes(k) && a === b && typeof a === 'string') {
            // It can lead to any schema of this file with that anchor, so inside a keyword that is not analysed the whole file counts.
            if (!leaves(a) && !this.sameFile(x.ctx.side, y.ctx.side))
                return false;
            return later({ v: { $ref: a }, ctx: x.ctx }, { v: { $ref: b }, ctx: y.ctx });
        }
        if (['enum', 'required', 'type'].includes(k) && Array.isArray(a) && Array.isArray(b))
            return deepEqual([...new Set(a.map(canon))].sort(), [...new Set(b.map(canon))].sort());
        const sub = (p, q) => later({ v: p, ctx: x.ctx }, { v: q, ctx: y.ctx });
        if (SCHEMA_MAPS.has(k) && isObj(a) && isObj(b)) {
            const ks = Object.keys(a);
            return ks.length === Object.keys(b).length && ks.every((name) => Object.hasOwn(b, name) && sub(a[name], b[name]));
        }
        if (SCHEMA_LISTS.has(k) && Array.isArray(a) && Array.isArray(b))
            return a.length === b.length && a.every((v, i) => sub(v, b[i]));
        if (SCHEMA_VALUES.has(k) && !Array.isArray(a) && !Array.isArray(b))
            return sub(a, b);
        return deepEqual(a, b);
    }
}
/** A one-value enum, written as the const it is. */
function constForm(v) {
    const e = own(v, 'enum');
    if (!Array.isArray(e) || e.length !== 1 || Object.hasOwn(v, 'const'))
        return v;
    return Object.fromEntries([...Object.entries(v).filter(([k]) => k !== 'enum'), ['const', e[0]]]);
}
const besidesRef = (o, loose) => Object.keys(o).filter((k) => k !== '$ref' && !DEFS.includes(k) && !(loose && isAnnotation(k)));
/** The schema behind a `$ref` that stands alone. Undefined when such `$ref`s only lead back to each other: that means nothing. */
function follow(node, loose) {
    const seen = new Set();
    let n = node.ctx.side.enter(node.v, node.ctx);
    while (isObj(n.v) && typeof n.v.$ref === 'string' && besidesRef(n.v, loose).length === 0) {
        if (seen.has(n.v))
            return undefined;
        seen.add(n.v);
        const target = n.ctx.side.resolve(n.v.$ref, n.ctx);
        if (!target)
            break;
        n = target;
    }
    return n;
}
const ANY = { v: {}, ctx: undefined };
ANY.ctx = new Side(ANY.v, '', {}).rootDoc.root.ctx;
function atoms(type) {
    if (type === undefined)
        return ALL_ATOMS;
    const list = Array.isArray(type) ? type : [type];
    const out = new Set();
    for (const t of list) {
        if (typeof t !== 'string' || !Object.hasOwn(ATOMS, t))
            return undefined;
        for (const atom of ATOMS[t])
            out.add(atom);
    }
    return out.size > 0 ? out : undefined;
}
function names(required) {
    if (required === undefined)
        return new Set();
    if (!Array.isArray(required) || required.some((r) => typeof r !== 'string'))
        return undefined;
    return new Set(required);
}
function openness(node) {
    if (!node)
        return 'open';
    const e = expand(node.ctx.side.enter(node.v, node.ctx));
    if (e.kind === 'false')
        return 'closed';
    if (e.kind === 'bad')
        return 'bad';
    if (e.kind === 'schema' && !e.ignored && [...e.kw.keys()].every(isAnnotation))
        return 'open';
    return 'schema';
}
/** The keywords of the given schemas and of all others that judge the same value with them. */
function closure(nodes) {
    const out = [];
    const seen = new Set();
    const stack = [...nodes];
    while (stack.length > 0) {
        const n = stack.pop();
        if (!isObj(n.v) || seen.has(n.v))
            continue;
        seen.add(n.v);
        const e = expand(n.ctx.side.enter(n.v, n.ctx));
        if (e.kind === 'split')
            stack.push(e.target, e.siblings);
        if (e.kind !== 'schema' && e.kind !== 'unresolved')
            continue;
        out.push(e.kw);
        for (const k of IN_PLACE) {
            const sub = e.kw.get(k);
            if (!sub)
                continue;
            const values = Array.isArray(sub.v) ? sub.v : k.startsWith('depend') && isObj(sub.v) ? Object.values(sub.v) : [sub.v];
            for (const v of values)
                stack.push({ v, ctx: sub.ctx });
        }
    }
    return out;
}
/** Every definition of a file, at any depth. */
function definitions(root) {
    const out = [];
    const stack = [{ node: root, path: [] }];
    while (stack.length > 0) {
        const { node, path } = stack.pop();
        for (const [sub, keys] of located(node.v, true)) {
            const next = { node: node.ctx.side.enter(sub, node.ctx), path: [...path, ...keys] };
            if (DEFS.includes(keys[0]))
                out.push(next);
            if (isObj(sub))
                stack.push(next);
        }
    }
    return out;
}
function locate(root, path) {
    let at = root;
    for (const k of path) {
        const v = Array.isArray(at.v) ? at.v[Number(k)] : own(at.v, k);
        if (v === undefined)
            return undefined;
        at = at.ctx.side.enter(v, at.ctx);
    }
    return at;
}
/** Every schema object that validation can reach from the root, following `$ref`. */
function reached(root) {
    const seen = new Set();
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop();
        if (!isObj(n.v) || seen.has(n.v))
            continue;
        seen.add(n.v);
        const target = typeof n.v.$ref === 'string' ? n.ctx.side.resolve(n.v.$ref, n.ctx) : undefined;
        if (target)
            stack.push(target);
        for (const sub of subschemas(n.v, false))
            stack.push(n.ctx.side.enter(sub, n.ctx));
    }
    return seen;
}
const DYNAMIC = ['$dynamicRef', '$recursiveRef'];
const leaves = (ref) => typeof ref === 'string' && !ref.startsWith('#');
/** True when every `$ref` points into the same document, so nothing outside it can change its meaning. */
function selfContained(schema) {
    const stack = [schema];
    while (stack.length > 0) {
        const v = stack.pop();
        if (Array.isArray(v))
            for (const x of v)
                stack.push(x);
        else if (isObj(v)) {
            if (['$ref', ...DYNAMIC].some((k) => leaves(own(v, k))))
                return false;
            for (const x of Object.values(v))
                stack.push(x);
        }
    }
    return true;
}
/** Every URL a document is known by. */
/** For a draft in which `id` names a schema: the tool does not follow it, so it may not know everything that judges a value. */
function onlyWhatBreaks(found, same) {
    const why = 'Before draft 6 a schema can be named by "id", which the tool does not follow, so it cannot say that this is safe.';
    if (found.length === 0 && !same)
        return [{ rule: 'JS900', pointer: '', message: `The schema changed. ${why}` }];
    return found.map((f) => (['safe', 'warning'].includes(classOf(f)) ? { rule: 'JS900', pointer: f.pointer, message: `${f.message} ${why}` } : f));
}
export function idsOf(schema, file) {
    const ids = [...new Side(schema, file, {}).rootDoc.ids.keys()].filter((id) => id !== `repo:///${file.split('/').map(encodeURIComponent).join('/')}`);
    const legacy = own(schema, 'id');
    return typeof legacy === 'string' && isUrl(legacy) ? [...ids, resolveUri(legacy, 'repo:///')] : ids;
}
export function diffSchemas(oldSchema, newSchema, opts = {}) {
    const file = opts.file ?? '';
    const label = opts.label ?? file;
    if (oldSchema === undefined)
        return [];
    if (newSchema === undefined)
        return [change('JS016', label, '', 'The schema file was removed.')];
    try {
        if (selfContained(oldSchema) && selfContained(newSchema) && deepEqual(oldSchema, newSchema))
            return [];
        const old = new Side(oldSchema, opts.oldFile ?? file, opts.old ?? {}).rootDoc.root;
        const now = new Side(newSchema, file, opts.now ?? {}).rootDoc.root;
        const unevaluated = () => old.ctx.side.unevaluated || now.ctx.side.unevaluated;
        const before = unevaluated();
        // Definitions nothing in this file uses may still be used from outside it.
        const used = reached(old);
        const unused = definitions(old).filter((d) => !used.has(d.node.v));
        const compare = () => {
            const differ = new Differ(new Prover([old, ...unused.map((d) => d.node)], () => old.ctx.side.unevaluated));
            return [differ, [...differ.diff(old, now)]];
        };
        let [differ, found] = compare();
        // A file read on the way uses unevaluated*, which matters for what was compared before it was read.
        if (unevaluated() !== before)
            [differ, found] = compare();
        for (const { node, path } of unused) {
            const at = ptr(...path);
            const name = path.at(-1);
            const next = locate(now, path) ?? locate(now, path.with(-2, path.at(-2) === '$defs' ? 'definitions' : '$defs'));
            if (next === undefined) {
                found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} was removed. Nothing in this file uses it, but another file might.` });
                continue;
            }
            const inside = differ.diff(node, next);
            if (inside.every((f) => classOf(f) === 'safe'))
                found.push(...inside.map((f) => ({ ...f, pointer: at + f.pointer })));
            else
                found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} changed. Nothing in this file uses it, but another file might.` });
        }
        if (old.ctx.side.old || now.ctx.side.old)
            found = onlyWhatBreaks(found, deepEqual(oldSchema, newSchema));
        return found.map((f) => change(f.rule, label, f.pointer, f.message, f.proof, f.cls));
    }
    catch (e) {
        if (!(e instanceof RangeError))
            throw e;
        return [change('JS900', label, '', 'The schema is nested too deeply to compare.')];
    }
}
export function diffJsonSchema(oldSchema, newSchema, opts = {}) {
    return diffSchemas(oldSchema, newSchema, { ...(opts.file === undefined ? {} : { file: opts.file }), old: { resolve: opts.resolveOld }, now: { resolve: opts.resolveNew } });
}
