import { posix } from 'node:path';
import { change, CLASS_ORDER, RULES } from './types.js';
import { canon, deepEqual, isObj, own, ptr, show, showList } from './util.js';
const ANNOTATIONS = new Set(['title', 'description', 'examples', 'default', '$comment', 'deprecated', 'readOnly', 'writeOnly']);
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
    if (!isObj(v))
        return;
    for (const [k, sub] of Object.entries(v)) {
        if (SCHEMA_MAPS.has(k) && isObj(sub)) {
            if (withDefs || !DEFS.includes(k))
                yield* Object.values(sub);
        }
        else if (SCHEMA_LISTS.has(k) && Array.isArray(sub))
            yield* sub;
        else if (SCHEMA_VALUES.has(k))
            yield sub;
    }
}
class Side {
    resolver;
    docs = new Map();
    rootDoc;
    legacy = false;
    constructor(schema, file, resolver) {
        this.resolver = resolver;
        this.legacy = /draft-0[3-7]/.test(String(own(schema, '$schema') ?? ''));
        this.rootDoc = this.index(schema, file);
        this.docs.set(posix.normalize(file), this.rootDoc);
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
            value = this.resolver?.(path, from);
        }
        catch {
            value = undefined;
        }
        const doc = value === undefined ? undefined : this.index(value, path);
        this.docs.set(path, doc);
        return doc;
    }
    resolve(ref, ctx) {
        const hash = ref.indexOf('#');
        const path = hash < 0 ? ref : ref.slice(0, hash);
        const fragment = decode(hash < 0 ? '' : ref.slice(hash + 1));
        let doc = this.docs.get(posix.normalize(ctx.file));
        let at = { v: ctx.root, ctx };
        if (path !== '') {
            at = doc?.ids.get(resolveUri(path, ctx.base));
            if (!at && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.startsWith('/')) {
                const file = posix.normalize(posix.join(posix.dirname(ctx.file), decode(path)));
                if (file === '..' || file.startsWith('../'))
                    return undefined;
                doc = this.load(file, ctx.file);
                at = doc?.root;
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
        return { kind: 'unresolved', ref, kw };
    seen.add(v);
    const to = expand(target, seen);
    const notes = [];
    const asserts = [];
    for (const e of kw)
        (ANNOTATIONS.has(e[0]) || IDENTITY.has(e[0]) ? notes : asserts).push(e);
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
        return { kind: 'unresolved', ref: to.ref, kw: merged };
    const ignored = ctx.legacy && asserts.length > 0 ? { ...to.ignored, ...assertObj } : to.ignored;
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
const siblingCache = new WeakMap();
function siblingNode(node) {
    const v = node.v;
    let rest = siblingCache.get(v);
    if (!rest) {
        rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== '$ref' && !DEFS.includes(k)));
        siblingCache.set(v, rest);
    }
    return { v: rest, ctx: node.ctx };
}
class Differ {
    ids = new Map();
    cache = new Map();
    active = new Set();
    /** Pairs `same` has settled, so each part of a large schema is walked once and not once per `anyOf`. */
    equal = new Set();
    unequal = new Set();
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
            const rank = (f) => CLASS_ORDER.indexOf(RULES[f.rule] ?? 'unknown');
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
                const out = this.keywords(a.kw, b.kw);
                if (a.ref !== b.ref)
                    out.unshift({ rule: 'JS901', pointer: '/$ref', message: `$ref changed from ${show(a.ref)} to ${show(b.ref)}; neither can be resolved inside the repository.` });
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
        const out = this.keywords(a.kw, b.kw);
        if (!this.equals({ v: a.ignored ?? {}, ctx: a.ctx }, { v: b.ignored ?? {}, ctx: b.ctx })) {
            out.push({ rule: 'JS900', pointer: '', message: 'Keywords next to a $ref changed. Draft 7 says to ignore them, but some validators apply them.' });
        }
        return out;
    }
    keywords(a, b) {
        const out = [];
        const add = (rule, pointer, message) => void out.push({ rule, pointer, message });
        const nest = (at, found) => {
            for (const f of found)
                out.push({ ...f, pointer: at + f.pointer });
        };
        const val = (m, k) => m.get(k)?.v;
        const odd = (k) => {
            const [x, y] = [a.get(k), b.get(k)];
            if (!x && !y)
                return;
            if (x && y && this.equals(x, y, k))
                return;
            add('JS900', ptr(k), `${show(k)} was ${!x ? 'added' : !y ? 'removed' : 'changed'}. The tool does not analyse this, so it cannot say whether the change breaks anything.`);
        };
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
        }
        for (const k of [...LOWER, ...UPPER]) {
            if (done.has(k))
                continue;
            take(k);
            const zero = ZERO_DEFAULT.has(k) ? 0 : undefined;
            const [x, y] = [val(a, k) ?? zero, val(b, k) ?? zero];
            if (x === y)
                continue;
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
        else if (ua !== ub)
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
        }
        // additionalProperties
        take('additionalProperties');
        const pa = openness(a.get('additionalProperties'));
        const pb = openness(b.get('additionalProperties'));
        if (pa === 'bad' || pb === 'bad')
            odd('additionalProperties');
        else if (pa !== pb) {
            const tighter = pb === 'closed' || pa === 'open';
            const says = { open: 'any extra property', schema: 'extra properties that match a schema', closed: 'no extra properties' };
            add(tighter ? 'JS014' : 'JS015', '/additionalProperties', `additionalProperties went from allowing ${says[pa]} to allowing ${says[pb]}.`);
        }
        else if (pa !== 'closed') {
            nest('/additionalProperties', this.diff(a.get('additionalProperties') ?? ANY, b.get('additionalProperties') ?? ANY));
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
                // Extra properties had a schema of their own, or the name already had to be present: the value was judged before.
                const before = pa === 'schema' ? a.get('additionalProperties') : pa === 'open' && ra?.has(name) ? ANY : undefined;
                if (before)
                    nest(at, this.diff(before, node));
                else if (pa !== 'closed' && expand(node.ctx.side.enter(node.v, node.ctx)).kind === 'false') {
                    add('JS005', at, `Property ${show(name)} was added as \`false\`: it may no longer be sent.`);
                    continue;
                }
                if (!rb?.has(name))
                    add('JS002', at, `Optional property ${show(name)} was added.`);
            }
        }
        // items
        take('items');
        const [ia, ib] = [a.get('items'), b.get('items')];
        if (Array.isArray(ia?.v) || Array.isArray(ib?.v))
            odd('items');
        else if (ia || ib)
            nest('/items', this.diff(ia ?? ANY, ib ?? ANY));
        for (const k of ANNOTATIONS) {
            take(k);
            if (a.has(k) !== b.has(k) || !deepEqual(val(a, k), val(b, k)))
                add('JS017', ptr(k), `${k} was ${!a.has(k) ? 'added' : !b.has(k) ? 'removed' : 'changed'}.`);
        }
        for (const k of new Set([...a.keys(), ...b.keys()]))
            if (!done.has(k))
                odd(k);
        return out;
    }
    /**
     * Deep equality with every `$ref` followed, so a changed definition behind `allOf` is not missed.
     * A loop over the pairs still to compare, not recursion: large schemas link thousands of definitions.
     */
    equals(x, y, keyword) {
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
            const a = follow(next.a);
            const b = follow(next.b);
            if (!a || !b) {
                ok = a === b;
                current = next.parent;
                continue;
            }
            const key = this.pair(a.v, b.v);
            if (this.equal.has(key) || parents.has(key))
                continue;
            parents.set(key, next.parent);
            current = key;
            ok = !this.unequal.has(key) && this.sameNode(a, b, later);
        }
        // All pairs were compared without a difference, so all of them are equal. Otherwise whatever led to the difference is not.
        if (ok)
            for (const key of parents.keys())
                this.equal.add(key);
        else
            for (let key = current; key !== undefined; key = parents.get(key))
                this.unequal.add(key);
        return ok;
    }
    /** Compares one level and leaves the subschemas for `later`. */
    sameNode(a, b, later) {
        const [ra, rb] = [own(a.v, '$ref'), own(b.v, '$ref')];
        if (typeof ra === 'string' || typeof rb === 'string') {
            if (typeof ra !== 'string' || typeof rb !== 'string')
                return false;
            const ta = a.ctx.side.resolve(ra, a.ctx);
            const tb = b.ctx.side.resolve(rb, b.ctx);
            if (ta && tb)
                later(ta, tb);
            else if (ta || tb || ra !== rb)
                return false;
        }
        else if (!isObj(a.v) || !isObj(b.v) || !deepEqual(ra, rb))
            return deepEqual(a.v, b.v);
        const [va, vb] = [a.v, b.v];
        const [ka, kb] = [besidesRef(va), besidesRef(vb)];
        return ka.length === kb.length && ka.every((k) => Object.hasOwn(vb, k) && this.sameKeyword(k, { v: va[k], ctx: a.ctx }, { v: vb[k], ctx: b.ctx }, later));
    }
    sameKeyword(k, x, y, later) {
        const [a, b] = [x.v, y.v];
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
const besidesRef = (o) => Object.keys(o).filter((k) => k !== '$ref' && !DEFS.includes(k));
/** The schema behind a `$ref` that stands alone. Undefined when such `$ref`s only lead back to each other: that means nothing. */
function follow(node) {
    const seen = new Set();
    let n = node.ctx.side.enter(node.v, node.ctx);
    while (isObj(n.v) && typeof n.v.$ref === 'string' && besidesRef(n.v).length === 0) {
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
ANY.ctx = new Side(ANY.v, '', undefined).rootDoc.root.ctx;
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
    if (e.kind === 'schema' && !e.ignored && [...e.kw.keys()].every((k) => ANNOTATIONS.has(k)))
        return 'open';
    return 'schema';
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
/** True when every `$ref` points into the same document, so nothing outside it can change its meaning. */
function selfContained(schema) {
    const stack = [schema];
    while (stack.length > 0) {
        const v = stack.pop();
        if (Array.isArray(v))
            for (const x of v)
                stack.push(x);
        else if (isObj(v)) {
            const ref = own(v, '$ref');
            if (typeof ref === 'string' && !ref.startsWith('#'))
                return false;
            for (const x of Object.values(v))
                stack.push(x);
        }
    }
    return true;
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
        const old = new Side(oldSchema, opts.oldFile ?? file, opts.resolveOld).rootDoc.root;
        const now = new Side(newSchema, file, opts.resolveNew).rootDoc.root;
        const differ = new Differ();
        const found = [...differ.diff(old, now)];
        // Definitions nothing in this file uses may still be used from outside it.
        const used = reached(old);
        for (const container of DEFS) {
            const defs = own(old.v, container);
            if (!isObj(defs))
                continue;
            for (const [name, def] of Object.entries(defs)) {
                if (used.has(def))
                    continue;
                const at = ptr(container, name);
                const next = own(own(now.v, container), name) ?? own(own(now.v, container === '$defs' ? 'definitions' : '$defs'), name);
                if (next === undefined) {
                    found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} was removed. Nothing in this file uses it, but another file might.` });
                    continue;
                }
                const inside = differ.diff({ v: def, ctx: old.ctx }, { v: next, ctx: now.ctx });
                if (inside.every((f) => RULES[f.rule] === 'safe'))
                    found.push(...inside.map((f) => ({ ...f, pointer: at + f.pointer })));
                else
                    found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} changed. Nothing in this file uses it, but another file might.` });
            }
        }
        return found.map((f) => change(f.rule, label, f.pointer, f.message));
    }
    catch (e) {
        if (!(e instanceof RangeError))
            throw e;
        return [change('JS900', label, '', 'The schema is nested too deeply to compare.')];
    }
}
export function diffJsonSchema(oldSchema, newSchema, opts = {}) {
    return diffSchemas(oldSchema, newSchema, opts);
}
