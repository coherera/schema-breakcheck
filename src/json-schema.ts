import { posix } from 'node:path';
import { change, CLASS_ORDER, classFor, type Change, type ChangeClass, type RefResolver } from './types.js';
import { disjoint, matches } from './pattern.js';
import { evaluatesKnown, isAnnotation, Prover, type Proof } from './proof.js';
import { addressOf, canon, decode, deepEqual, fileOf, fileUrl, isObj, isUrl, isVague, own, ptr, readings, roughUrl, show, showList, TOP, topOf, type Address, type Obj } from './util.js';

/** Where a schema lives: needed to resolve the `$ref`s inside it, in its own revision. */
interface Ctx {
  side: Side;
  file: string;
  /** Base URI: `repo:///<file>`, or the nearest enclosing `$id`. */
  base: string;
  /** The base for a reader who takes a relative `$id` at the top of a file for the whole name, when there is one: see wholeName. */
  whole?: string | undefined;
  /** The base has no single address, so nothing that starts from it has one. */
  vague: boolean;
  /** The schema that `#/...` points into. */
  root: unknown;
  /** The draft that this part is read by: see draftOf. Empty when no file says so. */
  draft: string;
}
export interface Node {
  v: unknown;
  ctx: Ctx;
}
interface Doc {
  root: Node;
  /** The schemas that the tool finds by name: those in the places where a draft from 6 on has schemas. */
  ids: Map<string, Node>;
  anchors: Map<string, Node>;
  /** Every place where a schema can stand: see Side.place. */
  known: Set<string>;
  /** The file has a `$schema` of its own. */
  dated: boolean;
  /** An `$id` in it starts from the top of the repository, as in `/b.json`. */
  slashed?: boolean;
}
/** Everything in a file that has a name, wherever it stands: also in an annotation, in an example, or by `id`. */
interface Survey {
  /** By `<URI>`, or `<URI>#<name>`. `hidden`: the tool does not find it by that name. */
  names: Map<string, { node: Node; hidden: boolean }[]>;
  /** By roughUrl, and without the name after the `#`. */
  rough: Map<string, Node[]>;
  /** By `$dynamicAnchor`, and under the empty name those with `$recursiveAnchor`. */
  dynamic: Map<string, Node[]>;
  /** The base URIs that a reference in this place may start from: see Side.place. */
  bases: Map<string, string[]>;
  /** The same for an object, wherever it stands. */
  anywhere: Map<unknown, string[]>;
}
type Keywords = Map<string, Node>;
type Expanded =
  | { kind: 'bad' }
  | { kind: 'false' }
  | { kind: 'schema'; kw: Keywords; ignored?: Obj; ctx: Ctx }
  | { kind: 'unresolved'; ref: string; stamp: string; kw: Keywords }
  | { kind: 'split'; target: Node; siblings: Node };
interface Found {
  rule: string;
  pointer: string;
  message: string;
  /** For the rules whose class depends on the change. */
  cls?: ChangeClass;
  /** The rule of a change inside an anyOf or allOf branch, which is reported as JS020. */
  inner?: string;
  /** Why the change is safe. Without it no change is. */
  proof?: Proof;
}

const classOf = (f: Found): ChangeClass => classFor(f.rule, f.proof, f.cls);

/** After these, everything the old schema accepted is still accepted. Not JS013: a format that is added or changed can reject. */
const WIDER = new Set(['JS002', 'JS004', 'JS006', 'JS008', 'JS010', 'JS012', 'JS015', 'JS017', 'JS018', 'JS019']);
const wider = (f: Found): boolean => WIDER.has(f.inner ?? f.rule) && ['safe', 'warning'].includes(classOf(f));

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
const ATOMS: Record<string, string[]> = {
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

const keyOf = (file: string): string => (isUrl(file) ? file : posix.normalize(file));

/** How to find files of one revision. */
export interface Finder {
  resolve?: RefResolver | undefined;
  /** The path of the file that has this URL as its `$id`. */
  find?: ((uri: string) => string | undefined) | undefined;
  /** Every file that has this URL as its `$id`. */
  claims?: ((uri: string) => string[]) | undefined;
  /** Every other file in which something has this URL as its `$id`, where the tool does not find a schema by name. */
  tucked?: ((uri: string) => string[]) | undefined;
  /** Every file in which something has this URL as its name for a reader who takes a relative `$id` at the top of a file for the whole name. */
  whole?: ((uri: string) => string[]) | undefined;
  /** Every file that has this URL as its `$id`, when all of them have the same text. */
  copies?: ((uri: string) => string[]) | undefined;
  /** For a target that is there but cannot be read: something that changes when it changes. */
  stamp?: ((uri: string, path: string | undefined) => string) | undefined;
  /** Differs when anything changed in a file that a reference can lead to. */
  content?: (() => string) | undefined;
  /** The files that a reference may mean, for one that leads to none: its text, its URL, and the path it stands for. */
  maybe?: ((ref: string, uri: string, path: string | undefined) => string[]) | undefined;
}

/** Direct subschemas, by keyword. Never looks inside `enum`, `const`, `default` or unlisted keywords. */
function* subschemas(v: unknown, withDefs: boolean): Generator<unknown> {
  for (const [sub] of located(v, withDefs)) yield sub;
}

/** The same, each with the keys that lead to it. */
function* located(v: unknown, withDefs: boolean): Generator<[unknown, string[]]> {
  if (!isObj(v)) return;
  for (const [k, sub] of Object.entries(v)) {
    if (SCHEMA_MAPS.has(k) && isObj(sub)) {
      if (withDefs || !DEFS.includes(k)) for (const [name, x] of Object.entries(sub)) yield [x, [k, name]];
    } else if (SCHEMA_LISTS.has(k) && Array.isArray(sub)) for (const [i, x] of (sub as unknown[]).entries()) yield [x, [k, String(i)]];
    else if (SCHEMA_VALUES.has(k)) yield [sub, [k]];
  }
}

/** `7` or `2020-12` for the address of a draft. Anything else is a draft the tool does not know, and says which. */
function draftOf($schema: unknown): string {
  const m = typeof $schema === 'string' ? /^https?:\/\/json-schema\.org\/draft(?:-0([1-7])|\/(2019-09|2020-12|next))\/(?:hyper-)?schema#?$/.exec($schema) : null;
  return m?.[1] ?? m?.[2] ?? `not known: ${canon($schema)}`;
}
/** Here `id` names a schema. */
const isOld = (draft: string): boolean => /^[1-5]$/.test(draft);
/** Here `$id` names a schema and `id` says nothing. When no draft is known, it can be either. */
const isModern = (draft: string): boolean => /^([67]|2019-09|2020-12|next)$/.test(draft);
/** Draft 7 and older: keywords next to `$ref` are ignored. */
const isLegacy = (draft: string): boolean => /^[1-7]$/.test(draft);

const BEFORE_6 = 'Before draft 6 a schema can be named by "id", which the tool does not follow, so it cannot say that this is safe.';
/** More base URIs than this for one place, or more places with another meaning for one object, and the tool does not look which one is meant. */
const MAX_BASES = 32;
let sides = 0;

const twoFiles = (a: string, b: string): string => JSON.stringify([a, b]);
const split = (ref: string): [path: string, fragment: string] => {
  const hash = ref.indexOf('#');
  return hash < 0 ? [ref, ''] : [ref.slice(0, hash), decode(ref.slice(hash + 1))];
};

class Side {
  private docs = new Map<string, Doc | undefined>();
  /** All that was read, in the order of explore. */
  readonly files: Doc[] = [];
  readonly rootDoc: Doc;
  /** Some schema read so far uses unevaluatedProperties or unevaluatedItems. */
  unevaluated = false;
  /** Why the tool may not know everything that judges a value, when there is a reason. Then no change is safe. */
  doubt: string | undefined;
  /** Some object has more names or places than the tool looks at. */
  crowded = false;
  /** Some reference has no single address, so it can lead to any file. */
  stray = false;
  private surveys = new Map<Doc, Survey>();
  private readonly nr = sides++;
  private numbers = new Map<unknown, number>();
  private contexts = new Map<string, number>();
  private numbered = new WeakMap<Ctx, number>();
  private placed = new WeakMap<Ctx, Map<unknown, string>>();
  /** By the number of an object: the contexts it was seen in. */
  private seenIn = new Map<number, number[]>();

  /** By its path: a file on its own, with what it leads to. */
  private alone = new Map<string, Side>();
  /** By two paths: do these files, which have the same text, mean the same? */
  private copied = new Map<string, boolean>();

  /** `inherited`: the draft for a file that names none itself. */
  constructor(schema: unknown, file: string, readonly finder: Finder, inherited = '') {
    this.rootDoc = this.index(schema, file, inherited);
    this.docs.set(keyOf(file), this.rootDoc);
  }

  private number(v: unknown): number {
    let nr = this.numbers.get(v);
    if (nr === undefined) this.numbers.set(v, (nr = this.numbers.size));
    return nr;
  }

  /**
   * The key for all that is remembered about a schema. The object alone is not enough: an alias in a YAML file is one
   * object in several places, and what it means depends on the file, the base URI, the schema that `#/...` starts from
   * and the draft. Two places where all of these are the same mean the same, so the way to them is not in the key.
   */
  place(n: Node): string {
    let here = this.placed.get(n.ctx);
    if (!here) this.placed.set(n.ctx, (here = new Map()));
    let key = here.get(n.v);
    if (key === undefined) here.set(n.v, (key = this.placeOf(this.enter(n.v, n.ctx))));
    return key;
  }

  private placeOf({ v, ctx }: Node): string {
    const nr = this.number(v);
    if (typeof v !== 'object' || v === null) return `${this.nr}.${nr}`;
    let context = this.numbered.get(ctx);
    if (context === undefined) {
      const key = JSON.stringify([ctx.file, ctx.base, ctx.whole, ctx.vague, this.number(ctx.root), ctx.draft]);
      context = this.contexts.get(key) ?? this.contexts.size;
      this.contexts.set(key, context);
      this.numbered.set(ctx, context);
    }
    const all = this.seenIn.get(nr);
    if (!all) this.seenIn.set(nr, [context]);
    else if (!all.includes(context)) {
      // Aliases that go round in a circle can have a new address in every round. This is where that ends.
      if (all.length >= MAX_BASES) {
        this.crowded = true;
        this.doubt ??= `${show(this.fileName(ctx))} has a schema that stands in too many places with different addresses, so the tool cannot say that this is safe.`;
        [context] = all as [number];
      } else all.push(context);
    }
    return `${this.nr}.${nr}.${context}`;
  }

  /** The context that applies inside `v`: an `$id` starts a new base. */
  enter(v: unknown, ctx: Ctx): Node {
    // What stands beside a `$ref` is a part of the schema with the `$ref`, and `#` is still that one.
    if (ctx.root === ((isObj(v) ? besideRef.get(v) : undefined) ?? v)) return { v, ctx };
    let next = ctx;
    const dialect = own(v, '$schema');
    if (typeof dialect === 'string') next = { ...next, draft: draftOf(dialect) };
    const id = own(v, '$id');
    if (typeof id === 'string' && id !== '' && !id.startsWith('#') && !(isLegacy(next.draft) && typeof own(v, '$ref') === 'string')) {
      const to = this.address(id, ctx);
      next = { ...next, base: readings(to)[0], whole: this.wholeName(id, ctx), vague: isVague(id, to), root: v };
    }
    return { v, ctx: next };
  }

  /**
   * The base inside a schema with this `$id`, for a reader who takes a relative `$id` at the top of a file for the whole
   * name and does not start it from where the file is. Undefined when that is no other base.
   */
  private wholeName(id: string, ctx: Ctx): string | undefined {
    const from = ctx.root === undefined ? (isUrl(id) ? undefined : TOP) : ctx.whole;
    return from === undefined ? undefined : topOf(readings(addressOf(id, from))[0]);
  }

  /** What a reference or an `$id` in this place stands for. */
  private address(ref: string, ctx: Ctx): Address {
    const to = addressOf(ref, ctx.base);
    return to.sure && ctx.vague && !isUrl(ref) ? { sure: false, readings: [to.url], forms: to.forms } : to;
  }

  private fileBase(file: string): Address {
    return isUrl(file) ? addressOf(file) : { sure: true, url: fileUrl(file), forms: [] };
  }

  /** `inherited`: the draft for a file that names none itself. */
  private index(schema: unknown, file: string, inherited: string): Doc {
    const from = this.fileBase(file);
    const [base] = readings(from);
    const $schema = own(schema, '$schema');
    const root = this.enter(schema, { side: this, file, base, vague: !from.sure, root: undefined, draft: $schema === undefined ? inherited : draftOf($schema) });
    if (root.ctx.root === undefined) root.ctx = { ...root.ctx, root: schema };
    const doc: Doc = { root, ids: new Map([[base, root]]), anchors: new Map(), known: new Set(), dated: $schema !== undefined };
    this.files.push(doc);
    const stack: Node[] = [root];
    while (stack.length > 0) {
      const n = stack.pop() as Node;
      // An alias in a YAML file can lead back to where it stands.
      const at = this.place(n);
      if (!isObj(n.v) || doc.known.has(at)) continue;
      doc.known.add(at);
      if (Object.hasOwn(n.v, 'unevaluatedProperties') || Object.hasOwn(n.v, 'unevaluatedItems')) this.unevaluated = true;
      if (isOld(n.ctx.draft) || (!isModern(n.ctx.draft) && typeof own(n.v, 'id') === 'string')) this.doubt ??= BEFORE_6;
      if (n.ctx.draft.startsWith('not known') && typeof own(n.v, '$ref') === 'string' && besidesRef(n.v, true).some((k) => !IDENTITY.has(k))) {
        this.doubt ??= 'The $schema names a draft that the tool does not know, and drafts do not agree on keywords next to a $ref, so it cannot say that this is safe.';
      }
      if (n.ctx.root === n.v && !doc.ids.has(n.ctx.base)) doc.ids.set(n.ctx.base, n);
      const id = own(n.v, '$id');
      for (const a of [own(n.v, '$anchor'), own(n.v, '$dynamicAnchor'), typeof id === 'string' && id.startsWith('#') ? id.slice(1) : undefined]) {
        if (typeof a === 'string' && a !== '') doc.anchors.set(`${n.ctx.base}#${a}`, n);
      }
      for (const sub of subschemas(n.v, true)) if (isObj(sub)) stack.push(this.enter(sub, n.ctx));
    }
    return doc;
  }

  /** Looks at every object in a file. It takes a name for a name wherever it stands, because validators do not agree on that. */
  private survey(doc: Doc): Survey {
    const done = this.surveys.get(doc);
    if (done) return done;
    const out: Survey = { names: new Map(), rough: new Map(), dynamic: new Map(), bases: new Map(), anywhere: new Map() };
    this.surveys.set(doc, out);
    const put = <T>(into: Map<string, T[]>, key: string, x: T): void => void (into.get(key)?.push(x) ?? into.set(key, [x]));
    const stack: { v: unknown; ctx: Ctx; bases: string[] }[] = [{ v: doc.root.v, ctx: doc.root.ctx, bases: readings(this.fileBase(doc.root.ctx.file)) }];
    while (stack.length > 0) {
      const { v, ctx: above, bases: from } = stack.pop() as (typeof stack)[number];
      if (Array.isArray(v)) {
        for (const x of v as unknown[]) if (typeof x === 'object') stack.push({ v: x, ctx: above, bases: from });
        continue;
      }
      if (!isObj(v)) continue;
      const n = this.enter(v, above);
      const at = this.place(n);
      const known = doc.known.has(at);
      const ids = [own(v, '$id'), isModern(n.ctx.draft) ? undefined : own(v, 'id')].filter((x) => typeof x === 'string').map(split);
      const moved = ids.flatMap(([path]) => (path === '' ? [] : from.flatMap((b) => readings(addressOf(path, b)))));
      const sure = known && isModern(n.ctx.draft) && !(isLegacy(n.ctx.draft) && typeof own(v, '$ref') === 'string');
      const seen = out.bases.get(at);
      const bases = moved.length === 0 && !seen ? from : [...new Set([...(seen ?? []), ...(sure && moved.length > 0 ? [] : from), ...moved])];
      // The same object can stand in several places that mean the same.
      if (seen && bases.length === seen.length) continue;
      if (bases.length > MAX_BASES) {
        this.crowded = true;
        this.doubt ??= `${show(this.fileName(n.ctx))} has too many schemas with a name inside each other, so the tool cannot say that this is safe.`;
        continue;
      }
      out.bases.set(at, bases);
      out.anywhere.set(v, [...new Set([...(out.anywhere.get(v) ?? []), ...bases])]);
      const name = (uri: string, fragment: string): void => {
        const key = fragment === '' ? uri : `${uri}#${fragment}`;
        const found = (fragment === '' ? doc.ids : doc.anchors).get(key);
        put(out.names, key, { node: n, hidden: !found || this.place(found) !== at });
        put(out.rough, roughUrl(uri), n);
      };
      for (const [path, fragment] of ids) for (const b of from) if (path !== '' || fragment !== '') for (const uri of path === '' ? [b] : readings(addressOf(path, b))) name(uri, fragment);
      for (const k of ['$anchor', '$dynamicAnchor']) if (typeof v[k] === 'string' && Object.hasOwn(v, k)) for (const b of bases) name(b, v[k]);
      if (typeof own(v, '$dynamicAnchor') === 'string') put(out.dynamic, v.$dynamicAnchor as string, n);
      if (own(v, '$recursiveAnchor') === true) put(out.dynamic, '', n);
      for (const x of Object.values(v)) if (typeof x === 'object') stack.push({ v: x, ctx: n.ctx, bases });
    }
    return out;
  }

  /**
   * The names in this file that only a survey finds. Data has an `id` too, and a list of schemas has their addresses
   * there. So `id` counts only in a file that names a draft, or has `properties` or definitions at the top.
   */
  hiddenNames(): string[] {
    const { root } = this.rootDoc;
    const schema = isOld(root.ctx.draft) || isModern(root.ctx.draft) || ['properties', ...DEFS].some((k) => isObj(own(root.v, k)));
    return [...this.survey(this.rootDoc).names].filter(([, all]) => all.some((x) => x.hidden && (schema || typeof own(x.node.v, '$id') === 'string'))).map(([name]) => name.replace(/#.*$/s, ''));
  }

  private fileName(ctx: Ctx): string {
    // While the first file is still being read, there is no other to name it from.
    const from = (this.rootDoc as Doc | undefined)?.root.ctx.file ?? ctx.file;
    return isUrl(ctx.file) ? ctx.file : posix.relative(posix.dirname(from), ctx.file);
  }

  /**
   * Reads every file that this schema leads to, and looks for references that the tool cannot follow although they lead,
   * or may lead, into one of these files. One that leads to none of them is not in doubt: it leaves the repository.
   */
  explore(): void {
    const seen = new Set<string>();
    const refs: { k: string; ref: string; n: Node }[] = [];
    const stack: Node[] = [this.rootDoc.root];
    const visit = (): void => {
      while (stack.length > 0) {
        const n = stack.pop() as Node;
        if (!isObj(n.v) || seen.has(this.place(n))) continue;
        seen.add(this.place(n));
        for (const k of ['$ref', ...DYNAMIC]) {
          const ref = own(n.v, k);
          if (typeof ref !== 'string') continue;
          refs.push({ k, ref, n });
          const to = this.resolve(ref, n.ctx);
          if (to) stack.push(to);
        }
        // In the order of the names, so that the files come in the same order when only the order of keys differs.
        const subs = [...located(n.v, n.ctx.file === this.rootDoc.root.ctx.file)].map(([sub, at]) => [ptr(...at), sub] as const).sort(([a], [b]) => (a < b ? -1 : 1));
        for (const [, sub] of subs) stack.push(this.enter(sub, n.ctx));
        for (const k of Object.keys(n.v).sort()) if (isOpaque(k)) stack.push(...refsIn({ v: n.v[k], ctx: n.ctx }));
      }
    };
    visit();
    for (let size = -1; size !== seen.size + this.files.length; ) {
      size = seen.size + this.files.length;
      for (const { k, ref, n } of refs) {
        const [path] = split(ref);
        if (path !== '' && !this.address(path, n.ctx).sure) {
          this.stray = true;
          this.doubt ??= `${k} ${show(ref)} in ${this.fileName(n.ctx)} has no single address: what it stands for depends on who reads it, so the tool cannot say that this is safe.`;
        }
        const { missing, others } = this.elsewhere(k, ref, n, seen);
        if (!missing && others.length === 0) continue;
        this.doubt ??= `${k} ${show(ref)} in ${this.fileName(n.ctx)} ${missing ? 'leads into a file that the tool read, to a place that it cannot find there' : 'can lead to a place that the tool does not follow'}, so it cannot say that this is safe.`;
        stack.push(...others);
      }
      visit();
    }
    // Without a $schema a file is read like the root, and another validator reads it like the file that refers to it.
    const legacy = isLegacy(this.rootDoc.root.ctx.draft);
    const undated = this.files.find((d) => d !== this.rootDoc && !d.dated);
    if (undated && this.files.some((d) => isLegacy(d.root.ctx.draft) !== legacy)) this.doubt ??= `${this.fileName(undated.root.ctx)} names no draft, and it is read together with files of different drafts, so the tool cannot say that this is safe.`;
  }

  /** Where a reference may lead to, other than to what `resolve` answers. `missing`: it leads into a file that was read, and `resolve` finds nothing there. */
  private elsewhere(k: string, ref: string, n: Node, seen: Set<string>): { missing: boolean; others: Node[] } {
    const [path, fragment] = split(ref);
    const to = this.resolve(ref, n.ctx);
    const target = to && this.place(to);
    const others = new Set<Node>();
    const doc = this.docs.get(keyOf(n.ctx.file)) as Doc;
    /** No file and no schema has the address. */
    const lost = !to && path !== '' && this.resolve(path, n.ctx) === undefined;
    const { bases, anywhere } = this.survey(doc);
    const from = bases.get(this.place(n)) ?? anywhere.get(n.v) ?? [n.ctx.base];
    for (const uri of new Set(path === '' ? from : from.flatMap((base) => readings(addressOf(path, base))))) {
      const at: Node[] = [];
      if (path !== '') {
        // `resolve` takes the file next to this one before the one that the base URI leads to.
        const file = this.finder.find?.(uri) ?? fileOf(uri);
        const other = file === undefined || this.docs.get(keyOf(n.ctx.file))?.ids.has(uri) ? undefined : this.load(file, n.ctx.file);
        if (other) {
          at.push(other.ids.get(uri) ?? other.root);
          // Which of several files with the same text is meant matters when a reference in it starts from where it is.
          for (const copy of this.finder.copies?.(uri) ?? []) if (copy !== file && !this.sameCopy(other, copy)) others.add((this.load(copy, n.ctx.file) ?? other).root);
        }
        if (lost) {
          // Whatever the name after the `#` is: the tool does not know that this is the file.
          for (const maybe of this.finder.maybe?.(path, uri, this.relative(path, n.ctx)) ?? []) {
            const doc = this.load(maybe, n.ctx.file);
            if (doc) others.add(doc.root);
          }
          for (const d of this.files) for (const x of this.survey(d).rough.get(roughUrl(uri)) ?? []) others.add(x);
        }
      }
      const pointer = fragment === '' || fragment.startsWith('/');
      for (const d of this.files) for (const x of this.survey(d).names.get(pointer ? uri : `${uri}#${fragment}`) ?? []) {
        // Two files that were read can have the same name in them, and then it matters when they differ.
        if (x.hidden || !to || (d !== this.docs.get(keyOf(to.ctx.file)) && !this.alike(this.apart(x.node), this.apart(to)))) at.push(x.node);
      }
      for (const x of at) {
        const there = pointer ? this.point(x, fragment) : x;
        if (!there) continue;
        // An anchor that a dynamic reference can end at, and that is compared where it stands, is no other place.
        const compared = k === '$dynamicRef' && !pointer && own(there.v, '$dynamicAnchor') === fragment && seen.has(this.place(there));
        if (this.place(there) !== target && !compared) others.add(there);
      }
    }
    // Which anchor a dynamic reference means depends on the way that leads to it.
    if (k !== '$ref' && (!to || (k === '$dynamicRef' ? own(to.v, '$dynamicAnchor') === fragment : own(to.v, '$recursiveAnchor') === true))) {
      for (const d of this.files) for (const x of this.survey(d).dynamic.get(k === '$dynamicRef' ? fragment : '') ?? []) if (!seen.has(this.place(x))) others.add(x);
    }
    if (path !== '') for (const x of this.otherFiles(path, n.ctx, this.resolve(path, n.ctx))) others.add(x);
    return { missing: !to && this.resolve(path, n.ctx) !== undefined, others: [...others] };
  }

  /** The files that a reference leads to for another reader, when `to` is where it leads here. */
  private otherFiles(path: string, ctx: Ctx, to: Node | undefined): Node[] {
    const mine = to && keyOf(to.ctx.file);
    const files = new Set<string>();
    // Several files that differ have the address. Which one a validator has under it depends on what it is given.
    const [uri] = readings(this.address(path, ctx));
    const there = fileOf(uri);
    // An `$id` in the same file comes before the same one in another file: see docs/RULES.md. Not before a path.
    const doc = this.docs.get(keyOf(ctx.file));
    const has = doc?.ids.has(uri) === true;
    // `/b.json` and `b.json` are one address in a repository, and two names for a validator that keeps them as they are.
    const here = has && (there === undefined || (!path.startsWith('/') && !slashed(doc)));
    const claims = here ? [] : (this.finder.claims?.(uri) ?? []);
    if (claims.length > 1 && this.finder.find?.(uri) === undefined) for (const file of claims) files.add(file);
    if (!here) for (const file of this.finder.tucked?.(uri) ?? []) files.add(file);
    // One schema has it by its `$id`, and a file by its path.
    if ((has || claims.length > 0) && there !== undefined) files.add(there);
    // The reader who takes a relative $id for the whole name. It knows a file by that, or by its path.
    if (!isUrl(path)) {
      const [asked] = readings(addressOf(path, ctx.whole ?? ctx.base));
      const name = topOf(asked);
      const named = this.finder.whole?.(name) ?? [];
      const file = fileOf(name);
      // It cannot have two files with one name. When the file next to this one is followed here and has it, as in a folder for each version, that is the one.
      const next = mine !== undefined && mine === this.relative(path, ctx) ? own(this.docs.get(mine)?.root.v, '$id') : undefined;
      if (typeof next !== 'string' || TOP + split(next)[0] !== asked) {
        if (!(here && named.includes(ctx.file))) for (const f of named) files.add(f);
        if (file !== undefined) files.add(file);
      }
    }
    return [...files].flatMap((file) => {
      const root = keyOf(file) === mine ? undefined : this.load(file, ctx.file)?.root;
      return !root || (to && this.place(to) === this.place(this.docOf(to).root) && this.alike(this.apart(root), this.apart(to))) ? [] : [root];
    });
  }

  private docOf(n: Node): Doc {
    return this.docs.get(keyOf(n.ctx.file)) as Doc;
  }

  /** The same schema, read apart from the others, so that a look at what it leads to does not count as reading that. */
  private apart(n: Node): Node {
    const doc = this.docOf(n);
    let side = this.alone.get(n.ctx.file);
    if (!side) this.alone.set(n.ctx.file, (side = new Side(doc.root.v, n.ctx.file, this.finder, doc.root.ctx.draft)));
    return { v: n.v, ctx: { ...n.ctx, side } };
  }

  private sameCopy(doc: Doc, path: string): boolean {
    const { file, draft } = doc.root.ctx;
    const key = twoFiles(file, path);
    let same = this.copied.get(key);
    if (same === undefined) {
      const value = this.finder.resolve?.(path, file);
      same = value !== undefined && this.alike(this.apart(doc.root), new Side(value, path, this.finder, draft).rootDoc.root);
      this.copied.set(key, same);
    }
    return same;
  }

  /** Do two schemas in two files say the same? Equal text does not, when a reference in it leads to something else from the other file. */
  private alike(a: Node, b: Node): boolean {
    const seen = new Set<string>();
    const whole: string[] = [];
    const stack: [Node, Node][] = [[a, b]];
    while (stack.length > 0) {
      const [x, y] = stack.pop() as [Node, Node];
      if (x.v === y.v && keyOf(x.ctx.file) === keyOf(y.ctx.file) && x.ctx.base === y.ctx.base && x.ctx.root === y.ctx.root && x.ctx.draft === y.ctx.draft) continue;
      const key = `${placeOf(x)} ${placeOf(y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (x.v === x.ctx.side.docOf(x).root.v && y.v === y.ctx.side.docOf(y).root.v) {
        const files = twoFiles(x.ctx.file, y.ctx.file);
        if (this.copied.get(files)) continue;
        whole.push(files);
      }
      if (x.ctx.side.crowded || y.ctx.side.crowded || x.ctx.draft !== y.ctx.draft) return false;
      if (!isObj(x.v) || !isObj(y.v)) {
        if (!Array.isArray(x.v) || !Array.isArray(y.v)) {
          if (!deepEqual(x.v, y.v)) return false;
          continue;
        }
        if (x.v.length !== y.v.length) return false;
        for (const [i, v] of (x.v as unknown[]).entries()) stack.push([{ v, ctx: x.ctx }, { v: y.v[i], ctx: y.ctx }]);
        continue;
      }
      const keys = Object.keys(x.v);
      if (keys.length !== Object.keys(y.v).length) return false;
      for (const k of keys) {
        if (!Object.hasOwn(y.v, k)) return false;
        stack.push([x.ctx.side.enter(x.v[k], x.ctx), y.ctx.side.enter(y.v[k], y.ctx)]);
      }
      for (const k of ['$ref', ...DYNAMIC]) {
        const ref = own(x.v, k);
        if (typeof ref !== 'string') continue;
        const [to, there] = [x.ctx.side.resolve(ref, x.ctx), y.ctx.side.resolve(ref, y.ctx)];
        if (to && there) stack.push([to, there]);
        else if (to || there || x.ctx.side.stamp(ref, x.ctx) !== y.ctx.side.stamp(ref, y.ctx)) return false;
      }
    }
    // Nothing was found to differ, so that holds for every two files on the way too.
    for (const files of whole) this.copied.set(files, true);
    return true;
  }

  private load(path: string, from: string): Doc | undefined {
    if (this.docs.has(path)) return this.docs.get(path);
    let value: unknown;
    try {
      value = this.finder.resolve?.(path, from);
    } catch {
      value = undefined;
    }
    const doc = value === undefined ? undefined : this.index(value, path, this.rootDoc.root.ctx.draft);
    this.docs.set(path, doc);
    return doc;
  }

  /** Where the target of a `$ref` may be: the file with that `$id`, the path next to this file, or the path from the top of the repository. */
  private places(path: string, to: Address, ctx: Ctx): string[] {
    const [uri] = readings(to);
    const out: (string | undefined)[] = [this.finder.find?.(uri), this.relative(path, ctx)];
    const file = fileOf(uri);
    if (file !== undefined) out.push(file);
    // Whoever looks the address up may know it in another form.
    else if (!this.finder.find) out.push(...readings(to), ...to.forms);
    return [...new Set(out.filter((p) => p !== undefined && p !== ''))] as string[];
  }

  private relative(path: string, ctx: Ctx): string | undefined {
    if (isUrl(path) || path.startsWith('/') || isUrl(ctx.file)) return undefined;
    const file = posix.normalize(posix.join(posix.dirname(ctx.file), decode(path)));
    return file === '..' || file.startsWith('../') ? undefined : file;
  }

  /** Differs between the revisions when an unreadable target in the repository changed. Empty for an external one. */
  stamp(ref: string, ctx: Ctx): string {
    const path = ref.replace(/#.*$/s, '');
    if (path === '') return '';
    const [uri] = readings(this.address(path, ctx));
    return this.finder.stamp?.(uri, this.relative(path, ctx) ?? fileOf(uri)) ?? '';
  }

  resolve(ref: string, ctx: Ctx): Node | undefined {
    const [path, fragment] = split(ref);
    let doc = this.docs.get(keyOf(ctx.file));
    let at: Node | undefined = { v: ctx.root, ctx };
    if (path !== '') {
      const to = this.address(path, ctx);
      const [uri] = readings(to);
      at = doc?.ids.get(uri);
      if (!at) {
        for (const file of this.places(path, to, ctx)) {
          doc = this.load(file, ctx.file);
          // A file that was found by a name which something else in it has is not what is meant.
          const named = doc && !doc.ids.has(uri) && this.finder.find?.(uri) === file ? this.survey(doc).names.get(uri) : undefined;
          const top = doc && this.place(doc.root);
          at = named?.every((x) => this.place(x.node) !== top) ? undefined : (doc?.ids.get(uri) ?? doc?.root);
          if (at) break;
        }
      }
    }
    if (!at || fragment === '') return at;
    return fragment.startsWith('/') ? this.point(at, fragment) : doc?.anchors.get(`${at.ctx.base}#${fragment}`);
  }

  /** Follows a JSON pointer. */
  private point(from: Node, pointer: string): Node | undefined {
    let at = from;
    if (pointer === '') return at;
    for (const raw of pointer.slice(1).split('/')) {
      const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
      const parent: unknown = at.v;
      let next: unknown;
      if (Array.isArray(parent)) next = /^(0|[1-9]\d*)$/.test(key) ? parent[Number(key)] : undefined;
      else next = own(parent, key);
      if (next === undefined) return undefined;
      at = this.enter(next, at.ctx);
    }
    return at;
  }
}

/** A reference that has no single address can lead to any file. */
const sameContent = (x: Side, y: Side): boolean => !(x.stray || y.stray) || x.finder.content?.() === y.finder.content?.();

/** True when both revisions read the same content, whatever the files are called now. */
function sameFiles(x: Side, y: Side): boolean {
  return x.files.length === y.files.length && x.files.every((d, i) => deepEqual(d.root.v, y.files[i]?.root.v));
}

const placeOf = (n: Node): string => n.ctx.side.place(n);

/** Keywords that hold a schema, schemas, a name or a value to compare. */
export const LISTED = new Set([...SCHEMA_MAPS, ...SCHEMA_LISTS, ...SCHEMA_VALUES, ...IDENTITY, '$ref', '$dynamicRef', '$recursiveRef', 'enum', 'const']);
/** A keyword in which the tool does not know what is a schema. */
const isOpaque = (k: string): boolean => !LISTED.has(k) && !isAnnotation(k);

/** Every object in there that has a `$ref`. */
function refsIn(node: Node): Node[] {
  const out: Node[] = [];
  const seen = new Set<string>();
  const stack = [node];
  while (stack.length > 0) {
    const { v, ctx } = stack.pop() as Node;
    if (typeof v !== 'object' || v === null) continue;
    const at = placeOf({ v, ctx });
    if (seen.has(at)) continue;
    seen.add(at);
    if (Array.isArray(v)) for (const x of v as unknown[]) stack.push({ v: x, ctx });
    if (!isObj(v)) continue;
    const n = ctx.side.enter(v, ctx);
    if (typeof own(v, '$ref') === 'string') out.push(n);
    for (const k of Object.keys(v).sort()) stack.push({ v: v[k], ctx: n.ctx });
  }
  return out;
}

/** A schema with its `$ref` followed. The target and its siblings are merged when that cannot change the meaning. */
function expand(node: Node, seen: Set<string> = new Set()): Expanded {
  const { v, ctx } = node;
  if (v === true) return { kind: 'schema', kw: new Map(), ctx };
  if (v === false) return { kind: 'false' };
  if (!isObj(v)) return { kind: 'bad' };
  const ref = v.$ref;
  const entries = Object.entries(v).filter(([k]) => !DEFS.includes(k) && !(k === '$ref' && typeof ref === 'string'));
  const kw: Keywords = new Map(entries.map(([k, sub]) => [k, { v: sub, ctx }]));
  if (typeof ref !== 'string') return { kind: 'schema', kw, ctx };

  const target = ctx.side.resolve(ref, ctx);
  const at = placeOf(node);
  if (!target || seen.has(at)) return { kind: 'unresolved', ref, stamp: target ? '' : ctx.side.stamp(ref, ctx), kw };
  seen.add(at);
  const to = expand(target, seen);
  const notes: [string, Node][] = [];
  const asserts: [string, Node][] = [];
  for (const e of kw) (isAnnotation(e[0]) || IDENTITY.has(e[0]) ? notes : asserts).push(e);
  const assertObj = Object.fromEntries(asserts.map(([k, n]) => [k, n.v]));

  if (to.kind === 'bad') return to;
  if (asserts.length > 0 && !isLegacy(ctx.draft) && !(to.kind === 'schema' && mergeable(to.kw, asserts))) {
    return { kind: 'split', target, siblings: siblingNode(node) };
  }
  if (to.kind === 'false') return to;
  if (to.kind === 'split') return to;
  const merged: Keywords = new Map([...to.kw].filter(([k]) => !IDENTITY.has(k)));
  for (const [k, n] of notes) merged.set(k, n);
  if (!isLegacy(ctx.draft) || to.kind === 'unresolved') for (const [k, n] of asserts) merged.set(k, n);
  if (to.kind === 'unresolved') return { kind: 'unresolved', ref: to.ref, stamp: to.stamp, kw: merged };
  const ignored = isLegacy(ctx.draft) && asserts.length > 0 ? { ...assertObj, ...(to.ignored ? { $ref: to.ignored } : {}) } : to.ignored;
  return { kind: 'schema', kw: merged, ctx, ...(ignored ? { ignored } : {}) };
}

function mergeable(target: Keywords, siblings: [string, Node][]): boolean {
  const names = siblings.map(([k]) => k);
  if ([...target.keys(), ...names].some((k) => k.startsWith('unevaluated'))) return false;
  if (names.some((k) => target.has(k))) return false;
  return !GROUPS.some((g) => names.some((k) => g.includes(k)) && g.some((k) => target.has(k)));
}

/** What stands next to a `$ref`, as a schema of its own. Only a copy of the text, so it is the same in every place. */
const siblingCache = new WeakMap<object, Obj>();
/** From such a schema back to the one that has the `$ref`. */
const besideRef = new WeakMap<object, Obj>();
function siblingNode(node: Node): Node {
  const v = node.v as Obj;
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
function standsAlone(node: Node): boolean {
  const n = node.ctx.side.enter(node.v, node.ctx);
  const e = expand(n);
  return !isLegacy(n.ctx.draft) && e.kind === 'schema' && !(isObj(n.v) && besideRef.has(n.v)) && [...e.kw.keys()].every(evaluatesKnown);
}

/** The objects of the file that this schema is written in: where a property that is added to it can have been added. */
function sites(node: Node): unknown[] {
  const beside = isObj(node.v) ? besideRef.get(node.v) : undefined;
  if (beside) return [beside];
  const chain: unknown[] = [];
  const seen = new Set<string>();
  let n: Node | undefined = node;
  while (n && !seen.has(placeOf(n))) {
    seen.add(placeOf(n));
    n = n.ctx.side.enter(n.v, n.ctx);
    chain.push(n.v);
    const ref = own(n.v, '$ref');
    n = typeof ref === 'string' ? n.ctx.side.resolve(ref, n.ctx) : undefined;
  }
  const declaring = chain.filter((v) => own(v, 'properties') !== undefined);
  return declaring.length > 0 ? declaring : chain;
}

class Differ {
  constructor(private prover: Prover, private stopAt?: ReadonlySet<string>) {}

  private topKey: string | undefined;
  private raw = 0;
  private cache = new Map<string, Found[]>();
  private active = new Set<string>();
  /** Pairs `same` has settled, so each part of a large schema is walked once and not once per `anyOf`. */
  private equal = new Set<string>();
  private unequal = new Set<string>();
  /** The same, with annotations left out. */
  private equalLoose = new Set<string>();
  private unequalLoose = new Set<string>();

  /** Something that both revisions have is read by another draft now. */
  redrafted = false;
  private drafts(a: Node, b: Node): void {
    if (a.ctx.draft !== b.ctx.draft && a.ctx.side !== ANY.ctx.side && b.ctx.side !== ANY.ctx.side) this.redrafted = true;
  }

  private pair(a: Node, b: Node): string {
    return `${placeOf(a)}:${placeOf(b)}`;
  }

  diffDefinition(old: Node, now: Node): Found[] {
    const o = old.ctx.side.enter(old.v, old.ctx);
    const n = now.ctx.side.enter(now.v, now.ctx);
    this.topKey = this.pair(o, n);
    try {
      return this.diff(old, now);
    } finally {
      this.topKey = undefined;
    }
  }

  private stopsAtCovered(o: Node, n: Node, key: string): boolean {
    if (!this.stopAt || this.raw !== 0) return false;
    if (key !== this.topKey && this.stopAt.has(key)) return true;
    const seen = new Set<string>([key]);
    let [co, cn] = [o, n];
    for (;;) {
      const [so, sn] = [pureStep(co), pureStep(cn)];
      if (!so && !sn) return false;
      co = so ? so.ctx.side.enter(so.v, so.ctx) : co;
      cn = sn ? sn.ctx.side.enter(sn.v, sn.ctx) : cn;
      const k = this.pair(co, cn);
      if (k !== this.topKey && this.stopAt.has(k)) return true;
      if (seen.has(k)) return false;
      seen.add(k);
    }
  }

  /** Pointers in the result are relative to this place. Recursion through `$ref` ends at a pair already being compared. */
  diff(old: Node, now: Node): Found[] {
    const o = old.ctx.side.enter(old.v, old.ctx);
    const n = now.ctx.side.enter(now.v, now.ctx);
    const key = this.pair(o, n);
    if (this.stopsAtCovered(o, n, key)) return [];
    const cacheKey = this.stopAt && this.raw > 0 ? `r:${key}` : key;
    const known = this.cache.get(cacheKey);
    if (known) return known;
    if (this.active.has(key)) return [];
    this.active.add(key);
    let out = this.compare(o, n);
    this.active.delete(key);
    if (out.length > MAX_FOUND) {
      const rank = (f: Found): number => CLASS_ORDER.indexOf(classOf(f));
      out = [...out].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_FOUND);
      out.push({ rule: 'JS900', pointer: '', message: `More than ${MAX_FOUND} changes here; the rest are not listed.` });
    }
    this.cache.set(cacheKey, out);
    return out;
  }

  private compare(o: Node, n: Node): Found[] {
    const a = expand(o);
    const b = expand(n);
    if (a.kind === 'bad' || b.kind === 'bad') {
      return deepEqual(o.v, n.v) ? [] : [{ rule: 'JS900', pointer: '', message: 'This is not a JSON Schema in one of the revisions, so the change cannot be judged.' }];
    }
    if (a.kind === 'split' || b.kind === 'split') {
      if (this.equals(o, n)) return [];
      if (a.kind === 'split' && b.kind === 'split') return [...this.diff(a.target, b.target), ...this.diff(a.siblings, b.siblings)];
      return [{ rule: 'JS900', pointer: '', message: 'Keywords next to a $ref overlap with the schema it points to, so the change cannot be judged.' }];
    }
    if (a.kind === 'unresolved' || b.kind === 'unresolved') {
      if (a.kind === 'unresolved' && b.kind === 'unresolved') {
        const out = this.keywords(a.kw, b.kw, false, sites(o));
        if (a.ref !== b.ref) out.unshift({ rule: 'JS901', pointer: '/$ref', message: `$ref changed from ${show(a.ref)} to ${show(b.ref)}; neither can be resolved inside the repository.` });
        else if (a.stamp !== b.stamp) out.unshift({ rule: 'JS901', pointer: '/$ref', message: `$ref ${show(a.ref)} points to something in the repository that changed. The tool cannot use it: it cannot be read, its name differs in upper and lower case, or several files have this $id.` });
        return out;
      }
      const [ref, which] = a.kind === 'unresolved' ? [a.ref, 'old'] : [(b as { ref: string }).ref, 'new'];
      return [{ rule: 'JS901', pointer: '/$ref', message: `$ref ${show(ref)} cannot be resolved inside the repository in the ${which} revision, so the two cannot be compared.` }];
    }
    if (a.kind === 'false' || b.kind === 'false') {
      if (a.kind === b.kind) return [];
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
  private combinator(k: string, x: Node | undefined, y: Node | undefined): Found[] | string | undefined {
    if (!x || !y || !Array.isArray(x.v) || !Array.isArray(y.v) || x.v.length === 0) return undefined;
    const branches = (n: Node): Node[] => (n.v as unknown[]).map((v) => ({ v, ctx: n.ctx }));
    const [a, b] = [branches(x), branches(y)];
    // The order of the branches means nothing. Pair up the equal ones, first those in the same place.
    const free = (n: Node[]): number[] => n.map((_, i) => i).filter((i) => !(a[i] && b[i] && this.equals(a[i], b[i])));
    const [left, right] = [free(a), free(b)];
    if (left.length * right.length > 10_000) return undefined;
    for (const i of [...left]) {
      const j = right.findIndex((r) => this.equals(a[i] as Node, b[r] as Node));
      if (j < 0) continue;
      right.splice(j, 1);
      left.splice(left.indexOf(i), 1);
    }
    if (left.length === 0 && right.length === 0) return [];
    if (k === 'anyOf' && left.length === 0) return [{ rule: 'JS019', pointer: '', message: `${right.length} branch(es) added to anyOf; more values are allowed now.` }];
    const [i] = left;
    if (i === undefined || a.length !== b.length || left.length !== 1 || right[0] !== i) return undefined;
    const [was, now] = [a[i] as Node, b[i] as Node];
    // In oneOf a branch that accepts more can make a value match twice, so nothing but annotations may differ.
    if (k === 'oneOf' && !this.equals(was, now, undefined, true)) return undefined;
    this.raw++;
    let found: Found[];
    try {
      found = this.diff(was, now);
    } finally {
      this.raw--;
    }
    const blocks = found.find((f) => classOf(f) === 'breaking' || classOf(f) === 'unknown' || (k === 'oneOf' && (f.inner ?? f.rule) !== 'JS017'));
    if (blocks) return `Branch ${i}: ${blocks.message}`;
    return found.map((f) => ({ ...f, rule: 'JS020', inner: f.inner ?? f.rule, cls: classOf(f), pointer: `/${i}${f.pointer}` }));
  }

  /** Takes out what moved between this schema and its combinators, and reports it as unknown. */
  private moves(a: Keywords, b: Keywords, add: (rule: string, pointer: string, message: string) => void): [Keywords, Keywords] {
    const changed = COMBINATORS.filter((k) => (a.has(k) || b.has(k)) && !(a.has(k) && b.has(k) && this.equals(a.get(k) as Node, b.get(k) as Node, k)));
    if (changed.length === 0) return [new Map(a), new Map(b)];
    const inside = (m: Keywords): Keywords[] => closure(changed.flatMap((k) => { const n = m.get(k); return n && Array.isArray(n.v) ? (n.v as unknown[]).map((v) => ({ v, ctx: n.ctx })) : []; }));
    const [ia, ib] = [inside(a), inside(b)];
    const [na, nb] = [new Map(a), new Map(b)];
    /** Gone from one place while more branches have it in the other. */
    const moved = (inA: boolean, inB: boolean, has: (m: Keywords) => boolean): boolean => {
      if (inA === inB) return false;
      const [ca, cb] = [ia.filter(has).length, ib.filter(has).length];
      return inA ? cb > ca : ca > cb;
    };
    const say = (what: string, at: string, into: boolean): void => add('JS900', at, `${what} moved ${into ? 'into' : 'out of'} ${changed.join(', ')}. The tool cannot say whether the result accepts the same data.`);
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      if (IN_PLACE.includes(k) || isAnnotation(k) || IDENTITY.has(k)) continue;
      if (!moved(a.has(k), b.has(k), (m) => m.has(k))) continue;
      say(k, ptr(k), a.has(k));
      na.delete(k);
      nb.delete(k);
    }
    const [pa, pb] = [na.get('properties'), nb.get('properties')];
    if (pa && pb && isObj(pa.v) && isObj(pb.v)) {
      const [va, vb] = [{ ...pa.v }, { ...pb.v }];
      for (const name of new Set([...Object.keys(va), ...Object.keys(vb)])) {
        const inA = Object.hasOwn(va, name);
        if (!moved(inA, Object.hasOwn(vb, name), (m) => own(m.get('properties')?.v, name) !== undefined)) continue;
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
        if (!moved(sa.has(name), sb.has(name), (m) => names(m.get('required')?.v)?.has(name) ?? false)) continue;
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
  private keywords(allA: Keywords, allB: Keywords, alone: boolean, where: unknown[]): Found[] {
    const out: Found[] = [];
    const add = (rule: string, pointer: string, message: string): void => void out.push({ rule, pointer, message });
    const nest = (at: string, found: Found[]): void => {
      for (const f of found) out.push({ ...f, pointer: at + f.pointer });
    };
    const val = (m: Keywords, k: string): unknown => m.get(k)?.v;
    for (const [k, x] of allA) if (allB.has(k)) this.drafts(x, allB.get(k) as Node);
    const [a, b] = this.moves(allA, allB, add);
    // One revision says const and the other enum: a const is an enum with one value.
    const form = (m: Keywords): string => `${m.has('const')} ${m.has('enum')}`;
    if (form(a) !== form(b)) {
      for (const [m, other] of [[a, b], [b, a]] as const) {
        const c = m.get('const');
        if (!c || m.has('enum') || !other.has('enum') || other.has('const')) continue;
        m.set('enum', { v: [c.v], ctx: c.ctx });
        m.delete('const');
      }
    }
    /** Without this keyword, unevaluatedProperties or unevaluatedItems somewhere above may now judge what it covered. */
    const uncovered = (at: string, what: string): void => {
      const sides = [...a.values(), ...b.values()].map((n) => n.ctx.side);
      if (sides.some((x) => x.unevaluated)) add('JS900', at, `${what} was removed. The schema also uses unevaluatedProperties or unevaluatedItems, which may now reject what it covered.`);
    };
    const odd = (k: string, detail?: string): void => {
      const [x, y] = [a.get(k), b.get(k)];
      if (!x && !y) return;
      if (x && y && this.equals(x, y, k)) return;
      add('JS900', ptr(k), `${show(k)} was ${!x ? 'added' : !y ? 'removed' : 'changed'}. ${detail ? `The tool cannot say whether this breaks anything. ${detail}` : 'The tool does not analyse this, so it cannot say whether the change breaks anything.'}`);
    };
    /** Keywords that were compared to the end: when nothing is reported about one, it means the same in both. */
    const settled = new Set<string>();
    const done = new Set<string>();
    const take = (...ks: string[]): void => ks.forEach((k) => done.add(k));

    // type
    take('type');
    const ta = atoms(val(a, 'type'));
    const tb = atoms(val(b, 'type'));
    if (!ta || !tb) odd('type');
    else {
      const lost = [...ta].filter((t) => !tb.has(t));
      const gained = [...tb].filter((t) => !ta.has(t));
      const from = a.has('type') ? show(val(a, 'type')) : 'any type';
      const to = b.has('type') ? show(val(b, 'type')) : 'any type';
      if (lost.length > 0) add('JS005', '/type', `Allowed type went from ${from} to ${to}; no longer allowed: ${lost.join(', ')}.`);
      else if (gained.length > 0) add('JS006', '/type', `Allowed type went from ${from} to ${to}; newly allowed: ${gained.join(', ')}.`);
      settled.add('type');
    }

    // enum, const
    take('enum', 'const');
    const ea = val(a, 'enum');
    const eb = val(b, 'enum');
    if ((ea !== undefined && !Array.isArray(ea)) || (eb !== undefined && !Array.isArray(eb))) odd('enum');
    else if (ea && !eb) add('JS008', '/enum', `enum was removed (it allowed ${showList(ea)}).`);
    else if (!ea && eb) add('JS007', '/enum', `enum was added; only ${showList(eb)} allowed now.`);
    else if (ea && eb) {
      const [sa, sb] = [new Set(ea.map(canon)), new Set(eb.map(canon))];
      const lost = ea.filter((x) => !sb.has(canon(x)));
      const gained = eb.filter((x) => !sa.has(canon(x)));
      if (lost.length > 0) add('JS007', '/enum', `enum no longer allows ${showList(lost)}.`);
      if (gained.length > 0) add('JS008', '/enum', `enum now also allows ${showList(gained)}.`);
      settled.add('enum');
    }
    if (a.has('const') && !b.has('const')) add('JS008', '/const', `const ${show(val(a, 'const'))} was removed.`);
    else if (!a.has('const') && b.has('const')) add('JS007', '/const', `const ${show(val(b, 'const'))} was added.`);
    else if (!deepEqual(val(a, 'const'), val(b, 'const'))) add('JS007', '/const', `const changed from ${show(val(a, 'const'))} to ${show(val(b, 'const'))}.`);

    // limits
    for (const end of ['Minimum', 'Maximum']) {
      const ex = `exclusive${end}`;
      const limit = end.toLowerCase();
      if (typeof val(a, ex) !== 'boolean' && typeof val(b, ex) !== 'boolean') continue;
      take(ex, limit);
      if (!deepEqual(val(a, ex), val(b, ex)) || !deepEqual(val(a, limit), val(b, limit))) {
        add('JS903', ptr(ex), `${ex} is written as a boolean (draft 4) and it or ${limit} changed.`);
      }
      settled.add(limit);
    }
    for (const k of [...LOWER, ...UPPER]) {
      if (done.has(k)) continue;
      take(k);
      const zero = ZERO_DEFAULT.has(k) ? 0 : undefined;
      const [x, y] = [val(a, k) ?? zero, val(b, k) ?? zero];
      if (x === y) {
        settled.add(k);
        continue;
      }
      if ((x !== undefined && typeof x !== 'number') || (y !== undefined && typeof y !== 'number')) odd(k);
      else if (x === undefined || !a.has(k)) add('JS009', ptr(k), `${k} ${show(y)} was added.`);
      else if (y === undefined || !b.has(k)) add('JS010', ptr(k), `${k} ${show(x)} was removed.`);
      else {
        const tighter = LOWER.includes(k) ? y > x : y < x;
        add(tighter ? 'JS009' : 'JS010', ptr(k), `${k} was ${tighter ? 'tightened' : 'loosened'} from ${x} to ${y}.`);
      }
    }
    take('uniqueItems');
    const [ua, ub] = [val(a, 'uniqueItems') ?? false, val(b, 'uniqueItems') ?? false];
    if (typeof ua !== 'boolean' || typeof ub !== 'boolean') odd('uniqueItems');
    else if (ua === ub) settled.add('uniqueItems');
    else add(ub ? 'JS009' : 'JS010', '/uniqueItems', `uniqueItems was turned ${ub ? 'on' : 'off'}.`);

    // pattern, multipleOf, format
    for (const k of ['pattern', 'multipleOf']) {
      take(k);
      if (a.has(k) && !b.has(k)) add('JS012', ptr(k), `${k} ${show(val(a, k))} was removed.`);
      else if (!a.has(k) && b.has(k)) add('JS011', ptr(k), `${k} ${show(val(b, k))} was added.`);
      else if (!deepEqual(val(a, k), val(b, k))) add('JS011', ptr(k), `${k} changed from ${show(val(a, k))} to ${show(val(b, k))}.`);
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
    if (!ra || !rb) odd('required');
    else {
      for (const name of rb) if (!ra.has(name)) add('JS003', '/required', `${show(name)} is now required.`);
      for (const name of ra) if (!rb.has(name)) add('JS004', '/required', `${show(name)} is no longer required.`);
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
    if (pa === 'bad' || pb === 'bad' || (takesOver && !alone)) odd('additionalProperties');
    else if (pa !== pb) {
      const tighter = pb === 'closed' || pa === 'open';
      const says = { open: 'any extra property', schema: 'extra properties that match a schema', closed: 'no extra properties' };
      add(tighter ? 'JS014' : 'JS015', '/additionalProperties', `additionalProperties went from allowing ${says[pa]} to allowing ${says[pb]}.`);
    } else if (pa !== 'closed') {
      nest('/additionalProperties', this.diff(before ?? ANY, b.get('additionalProperties') ?? ANY));
      settled.add('additionalProperties');
    } else settled.add('additionalProperties');

    if (a.has('additionalProperties') && !b.has('additionalProperties') && pa !== 'closed') uncovered('/additionalProperties', 'additionalProperties');

    // patternProperties
    take('patternProperties');
    const [qa, qb] = [a.get('patternProperties'), b.get('patternProperties')];
    const patterns: [string, Node][] = qa && isObj(qa.v) ? Object.entries(qa.v).map(([k, v]) => [k, { v, ctx: qa.ctx }]) : [];
    if ((qa && !isObj(qa.v)) || (qb && !isObj(qb.v))) odd('patternProperties');
    else {
      const later = (qb?.v ?? {}) as Obj;
      for (const [pattern, was] of patterns) {
        const at = ptr('patternProperties', pattern);
        if (Object.hasOwn(later, pattern)) nest(at, this.diff(was, { v: later[pattern], ctx: (qb as Node).ctx }));
        else {
          const open = pb === 'open';
          out.push({ rule: 'JS018', cls: open ? 'warning' : 'breaking', pointer: at, message: `Pattern ${show(pattern)} was removed from patternProperties${open ? '' : '; additionalProperties now applies to the names it covered'}.` });
          uncovered(at, `Pattern ${show(pattern)}`);
        }
      }
      for (const pattern of Object.keys(later)) {
        if (patterns.some(([p]) => p === pattern)) continue;
        const declared = isObj(val(a, 'properties')) ? Object.keys(val(a, 'properties') as Obj) : [];
        const fresh = covered === 'closed' && declared.every((name) => matches(pattern, name) === false) && patterns.every(([p]) => disjoint(p, pattern));
        out.push({ rule: 'JS018', cls: fresh ? 'warning' : 'breaking', pointer: ptr('patternProperties', pattern), message: `Pattern ${show(pattern)} was added to patternProperties; ${fresh ? 'names that match it were not allowed before' : 'names that match it are now constrained'}.` });
      }
      settled.add('patternProperties');
    }

    // properties
    take('properties');
    const [oa, ob] = [a.get('properties'), b.get('properties')];
    if ((oa && !isObj(oa.v)) || (ob && !isObj(ob.v))) odd('properties');
    else {
      const [ma, mb] = [(oa?.v ?? {}) as Obj, (ob?.v ?? {}) as Obj];
      for (const name of Object.keys(ma)) {
        const at = ptr('properties', name);
        const was: Node = { v: ma[name], ctx: (oa as Node).ctx };
        if (!Object.hasOwn(mb, name)) add('JS001', at, `Property ${show(name)} was removed.`);
        else nest(at, this.diff(was, { v: mb[name], ctx: (ob as Node).ctx }));
      }
      for (const name of Object.keys(mb)) {
        if (Object.hasOwn(ma, name)) continue;
        const at = ptr('properties', name);
        const node: Node = { v: mb[name], ctx: (ob as Node).ctx };
        // What the value under this name had to satisfy before: the patterns that match it, or else the schema for the names nothing covers.
        const known = patterns.filter(([p]) => matches(p, name) === true).map(([, was]) => was);
        const unsure = patterns.find(([p]) => matches(p, name) === undefined);
        if (unsure) {
          add('JS900', at, `Property ${show(name)} was added. The tool does not run the pattern ${show(unsure[0])} in patternProperties, so it cannot tell whether that covered the property before.`);
          continue;
        }
        const was = known.length > 0 ? known : covered === 'schema' || covered === 'bad' ? [rest as Node] : covered === 'open' && ra?.has(name) ? [ANY] : [];
        this.raw++;
        const compared = (() => {
          try {
            return was.map((w) => this.diff(w, node));
          } finally {
            this.raw--;
          }
        })();
        const fits = compared.find((found) => found.every(wider));
        if (compared.length > 0 && !fits) {
          const judge = known.length > 0 ? 'A pattern in patternProperties' : covered === 'open' ? 'required' : `${a.has('additionalProperties') ? 'additionalProperties' : 'unevaluatedProperties'}`;
          const least = compared.find((found) => !found.some((f) => classOf(f) === 'breaking' || classOf(f) === 'unknown')) ?? (compared[0] as Found[]);
          nest(at, least.map((f) => ({ ...f, message: `Property ${show(name)} was added. ${judge} already said something about it. Compared with that: ${f.message}` })));
          continue;
        }
        if (fits && known.length === 0) nest(at, fits);
        if (was.length === 0 && covered !== 'closed' && expand(node.ctx.side.enter(node.v, node.ctx)).kind === 'false') {
          add('JS005', at, `Property ${show(name)} was added as \`false\`: it may no longer be sent.`);
          continue;
        }
        if (rb?.has(name) && !ra?.has(name)) continue; // JS003 says it
        const answers = where.map((site) => this.prover.added(site, name, was.length > 0 ? 'included' : covered === 'closed' ? 'closed' : 'open'));
        const no = answers.find((x) => 'why' in x);
        const [yes] = answers;
        if (no && 'why' in no) add('JS900', at, `Property ${show(name)} was added. ${no.why}. Data that was valid may now be rejected.`);
        else if (yes && 'proof' in yes) {
          if (!rb?.has(name)) out.push({ rule: 'JS002', pointer: at, message: `Optional property ${show(name)} was added.`, proof: fits?.some((f) => f.proof === 'convention') ? 'convention' : yes.proof });
        } else add('JS900', at, `Property ${show(name)} was added, and the tool has no proof that this is safe.`);
      }
      settled.add('properties');
    }

    // items
    take('items');
    const [ia, ib] = [a.get('items'), b.get('items')];
    if (Array.isArray(ia?.v) || Array.isArray(ib?.v)) odd('items');
    else if (!ia && ib && openness(a.get('unevaluatedItems')) !== 'open') {
      // unevaluatedItems judged these items before, except those that contains matched in 2020-12.
      if (alone && !a.has('contains')) {
        nest('/items', this.diff(a.get('unevaluatedItems') as Node, ib));
        settled.add('items');
      } else odd('items');
    } else if (ia || ib) {
      nest('/items', this.diff(ia ?? ANY, ib ?? ANY));
      if (!ib) uncovered('/items', 'items');
      settled.add('items');
    }

    for (const k of COMBINATORS) {
      take(k);
      const found = this.combinator(k, a.get(k), b.get(k));
      if (Array.isArray(found)) {
        nest(ptr(k), found);
        settled.add(k);
      } else odd(k, found);
    }

    for (const k of new Set([...a.keys(), ...b.keys()])) {
      if (!isAnnotation(k)) continue;
      take(k);
      if (a.has(k) !== b.has(k) || !deepEqual(val(a, k), val(b, k))) out.push({ rule: 'JS017', pointer: ptr(k), message: `${k} was ${!a.has(k) ? 'added' : !b.has(k) ? 'removed' : 'changed'}.`, proof: 'annotation' });
    }
    for (const k of new Set([...a.keys(), ...b.keys()])) if (!done.has(k) && !(DYNAMIC.includes(k) && val(a, k) === val(b, k))) odd(k);
    for (const k of DYNAMIC) {
      const [x, y] = [a.get(k), b.get(k)];
      if (!x || !y || x.v !== y.v) continue;
      // Back to the whole schema, which is compared where it stands. Here, what accepts more there accepts more too.
      if (x.v === '#' && [x, y].every((n) => n.ctx.root === n.ctx.side.rootDoc.root.v)) {
        settled.add(k);
        continue;
      }
      // Compared like a $ref to the same target, which may be a file that changed.
      const asRef = (n: Node): Node => ({ v: { $ref: n.v }, ctx: n.ctx });
      if (this.equals(asRef(x), asRef(y), undefined, true)) settled.add(k);
      else add('JS900', ptr(k), `What ${k} ${show(x.v)} points to changed.`);
    }
    // Silence says "no change", so it needs a reason too.
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      const [x, y] = [a.get(k), b.get(k)];
      if (settled.has(k) || (x && y && this.equals(x, y, k)) || out.some((f) => f.pointer === ptr(k) || f.pointer.startsWith(`${ptr(k)}/`))) continue;
      add('JS900', ptr(k), `${show(k)} changed, and the tool has no proof that it means the same.`);
    }
    return out;
  }

  /**
   * Deep equality with every `$ref` followed, so a changed definition behind `allOf` is not missed.
   * A loop over the pairs still to compare, not recursion: large schemas link thousands of definitions.
   */
  private equals(x: Node, y: Node, keyword?: string, loose = false): boolean {
    const [equal, unequal] = loose ? [this.equalLoose, this.unequalLoose] : [this.equal, this.unequal];
    const todo: { a: Node; b: Node; parent: string | undefined }[] = [];
    const parents = new Map<string, string | undefined>();
    let current: string | undefined;
    const later: Later = (a, b) => {
      todo.push({ a, b, parent: current });
      return true;
    };
    let ok = keyword === undefined ? later(x, y) : this.sameKeyword(keyword, x, y, later);
    while (ok && todo.length > 0) {
      const next = todo.pop() as (typeof todo)[number];
      const a = follow(next.a, loose);
      const b = follow(next.b, loose);
      if (!a || !b) {
        ok = a === b;
        current = next.parent;
        continue;
      }
      const key = this.pair(a, b);
      if (equal.has(key) || parents.has(key)) continue;
      parents.set(key, next.parent);
      current = key;
      ok = !unequal.has(key) && this.sameNode(a, b, later, loose);
    }
    // All pairs were compared without a difference, so all of them are equal. Otherwise whatever led to the difference is not.
    if (ok) for (const key of parents.keys()) equal.add(key);
    else for (let key = current; key !== undefined; key = parents.get(key)) unequal.add(key);
    return ok;
  }

  private allSame: boolean | undefined;

  /** Compares one level and leaves the subschemas for `later`. */
  private sameNode(a: Node, b: Node, later: Later, loose: boolean): boolean {
    this.drafts(a, b);
    const [ra, rb] = [own(a.v, '$ref'), own(b.v, '$ref')];
    if (typeof ra === 'string' || typeof rb === 'string') {
      if (typeof ra !== 'string' || typeof rb !== 'string') return false;
      const ta = a.ctx.side.resolve(ra, a.ctx);
      const tb = b.ctx.side.resolve(rb, b.ctx);
      if (ta && tb) later(ta, tb);
      else if (ta || tb || ra !== rb || a.ctx.side.stamp(ra, a.ctx) !== b.ctx.side.stamp(rb, b.ctx)) return false;
    } else if (!isObj(a.v) || !isObj(b.v) || !deepEqual(ra, rb)) return deepEqual(a.v, b.v);
    const [va, vb] = [constForm(a.v as Obj), constForm(b.v as Obj)];
    const [ka, kb] = [besidesRef(va, loose), besidesRef(vb, loose)];
    return ka.length === kb.length && ka.every((k) => Object.hasOwn(vb, k) && this.sameKeyword(k, { v: va[k], ctx: a.ctx }, { v: vb[k], ctx: b.ctx }, later));
  }

  private sameKeyword(k: string, x: Node, y: Node, later: Later): boolean {
    const [a, b] = [x.v, y.v];
    if (DYNAMIC.includes(k) && a === b && typeof a === 'string') {
      // It can lead to any schema with that anchor, so inside a keyword that is not analysed all files count.
      if (!(this.allSame ??= sameFiles(x.ctx.side, y.ctx.side))) return false;
      return later({ v: { $ref: a }, ctx: x.ctx }, { v: { $ref: b }, ctx: y.ctx });
    }
    if (['enum', 'required', 'type'].includes(k) && Array.isArray(a) && Array.isArray(b)) return deepEqual([...new Set(a.map(canon))].sort(), [...new Set(b.map(canon))].sort());
    const sub = (p: unknown, q: unknown): boolean => later({ v: p, ctx: x.ctx }, { v: q, ctx: y.ctx });
    if (SCHEMA_MAPS.has(k) && isObj(a) && isObj(b)) {
      const ks = Object.keys(a);
      return ks.length === Object.keys(b).length && ks.every((name) => Object.hasOwn(b, name) && sub(a[name], b[name]));
    }
    if (SCHEMA_LISTS.has(k) && Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sub(v, b[i]));
    if (SCHEMA_VALUES.has(k) && !Array.isArray(a) && !Array.isArray(b)) return sub(a, b);
    if (!deepEqual(a, b)) return false;
    // The text is the same, and what a $ref in it leads to may not be.
    if (!isOpaque(k)) return true;
    const [p, q] = [refsIn(x), refsIn(y)];
    return p.length === q.length && p.every((n, i) => later(n, q[i] as Node));
  }
}

/** A one-value enum, written as the const it is. */
function constForm(v: Obj): Obj {
  const e = own(v, 'enum');
  if (!Array.isArray(e) || e.length !== 1 || Object.hasOwn(v, 'const')) return v;
  return Object.fromEntries([...Object.entries(v).filter(([k]) => k !== 'enum'), ['const', (e as unknown[])[0]]]);
}

const besidesRef = (o: Obj, loose: boolean): string[] => Object.keys(o).filter((k) => k !== '$ref' && !DEFS.includes(k) && !(loose && isAnnotation(k)));

/** One `$ref` step only when the node has no sibling keywords (assertions, annotations, or Draft-7 ignored siblings). */
function pureStep(n: Node): Node | undefined {
  if (!isObj(n.v) || typeof n.v.$ref !== 'string' || besidesRef(n.v, false).length > 0) return undefined;
  return n.ctx.side.resolve(n.v.$ref, n.ctx);
}

/** The schema behind a `$ref` that stands alone. Undefined when such `$ref`s only lead back to each other: that means nothing. */
function follow(node: Node, loose: boolean): Node | undefined {
  const seen = new Set<string>();
  let n = node.ctx.side.enter(node.v, node.ctx);
  while (isObj(n.v) && typeof n.v.$ref === 'string' && besidesRef(n.v, loose).length === 0) {
    const at = placeOf(n);
    if (seen.has(at)) return undefined;
    seen.add(at);
    const target = n.ctx.side.resolve(n.v.$ref, n.ctx);
    if (!target) break;
    n = target;
  }
  return n;
}

/** Puts a pair on the list of pairs still to compare. Always true: the answer comes later. */
type Later = (a: Node, b: Node) => boolean;

const ANY: Node = { v: {}, ctx: undefined as unknown as Ctx };
ANY.ctx = new Side(ANY.v, '', {}).rootDoc.root.ctx;

function atoms(type: unknown): Set<string> | undefined {
  if (type === undefined) return ALL_ATOMS;
  const list: unknown[] = Array.isArray(type) ? type : [type];
  const out = new Set<string>();
  for (const t of list) {
    if (typeof t !== 'string' || !Object.hasOwn(ATOMS, t)) return undefined;
    for (const atom of ATOMS[t] as string[]) out.add(atom);
  }
  return out.size > 0 ? out : undefined;
}

function names(required: unknown): Set<string> | undefined {
  if (required === undefined) return new Set();
  if (!Array.isArray(required) || required.some((r) => typeof r !== 'string')) return undefined;
  return new Set(required as string[]);
}

function openness(node: Node | undefined): 'open' | 'schema' | 'closed' | 'bad' {
  if (!node) return 'open';
  const e = expand(node.ctx.side.enter(node.v, node.ctx));
  if (e.kind === 'false') return 'closed';
  if (e.kind === 'bad') return 'bad';
  if (e.kind === 'schema' && !e.ignored && [...e.kw.keys()].every(isAnnotation)) return 'open';
  return 'schema';
}

/** The keywords of the given schemas and of all others that judge the same value with them. */
function closure(nodes: Node[]): Keywords[] {
  const out: Keywords[] = [];
  const seen = new Set<string>();
  const stack = [...nodes];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    if (!isObj(n.v) || seen.has(placeOf(n))) continue;
    seen.add(placeOf(n));
    const e = expand(n.ctx.side.enter(n.v, n.ctx));
    if (e.kind === 'split') stack.push(e.target, e.siblings);
    if (e.kind !== 'schema' && e.kind !== 'unresolved') continue;
    out.push(e.kw);
    for (const k of IN_PLACE) {
      const sub = e.kw.get(k);
      if (!sub) continue;
      const values: unknown[] = Array.isArray(sub.v) ? (sub.v as unknown[]) : k.startsWith('depend') && isObj(sub.v) ? Object.values(sub.v) : [sub.v];
      for (const v of values) stack.push({ v, ctx: sub.ctx });
    }
  }
  return out;
}

/** Every definition of a file, at any depth. */
function definitions(root: Node): { node: Node; path: string[] }[] {
  const out: { node: Node; path: string[] }[] = [];
  const stack: { node: Node; path: string[] }[] = [{ node: root, path: [] }];
  while (stack.length > 0) {
    const { node, path } = stack.pop() as (typeof stack)[number];
    for (const [sub, keys] of located(node.v, true)) {
      const next = { node: node.ctx.side.enter(sub, node.ctx), path: [...path, ...keys] };
      if (DEFS.includes(keys[0] as string)) out.push(next);
      if (isObj(sub)) stack.push(next);
    }
  }
  return out;
}

function locate(root: Node, path: string[]): Node | undefined {
  let at: Node = root;
  for (const k of path) {
    const v: unknown = Array.isArray(at.v) ? (at.v as unknown[])[Number(k)] : own(at.v, k);
    if (v === undefined) return undefined;
    at = at.ctx.side.enter(v, at.ctx);
  }
  return at;
}

/** Every place that validation can reach from the root, following `$ref`. */
function reached(root: Node): Set<string> {
  const seen = new Set<string>();
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const n = stack.pop() as Node;
    if (!isObj(n.v) || seen.has(placeOf(n))) continue;
    seen.add(placeOf(n));
    const target = typeof n.v.$ref === 'string' ? n.ctx.side.resolve(n.v.$ref, n.ctx) : undefined;
    if (target) stack.push(target);
    for (const sub of subschemas(n.v, false)) stack.push(n.ctx.side.enter(sub, n.ctx));
  }
  return seen;
}

const DYNAMIC = ['$dynamicRef', '$recursiveRef'];
const leaves = (ref: unknown): boolean => typeof ref === 'string' && !ref.startsWith('#');

/** True when every `$ref` points into the same document, so nothing outside it can change its meaning. */
function selfContained(schema: unknown): boolean {
  const stack: unknown[] = [schema];
  while (stack.length > 0) {
    const v = stack.pop();
    if (Array.isArray(v)) for (const x of v as unknown[]) stack.push(x);
    else if (isObj(v)) {
      if (['$ref', ...DYNAMIC].some((k) => leaves(own(v, k)))) return false;
      for (const x of Object.values(v)) stack.push(x);
    }
  }
  return true;
}

export interface SchemaDiffOptions {
  file?: string;
  /** Path in the old revision, when the file was renamed. */
  oldFile?: string;
  old?: Finder;
  now?: Finder;
  /** Name printed in the result, when it differs from the path used to resolve `$ref`. */
  label?: string;
  /** Set to `public` to compare unused definitions as if external schemas refer to them. */
  definitions?: 'public' | undefined;
}

/** For a schema of which the tool may not know everything that judges a value, with the reason. */
function onlyWhatBreaks(found: Found[], why: string, same: boolean): Found[] {
  if (found.length === 0 && !same) return [{ rule: 'JS900', pointer: '', message: `The schema changed, or a file that it refers to. ${why}` }];
  return found.map((f) => (['safe', 'warning'].includes(classOf(f)) ? { rule: 'JS900', pointer: f.pointer, message: `${f.message} ${why}` } : f));
}

const slashed = (doc: Doc): boolean => (doc.slashed ??= [...doc.ids.values()].some((n) => String(own(n.v, '$id') ?? '').startsWith('/')));

/**
 * Every URL a document is known by. `hidden`: those of schemas in it that the tool does not find there by name. `top`:
 * the relative URL that the whole file is named by, as it is written. Some validators take that for its name wherever it is.
 */
export function idsOf(schema: unknown, file: string): { ids: string[]; hidden: string[]; top: string[]; whole: string[]; crowded: boolean } {
  const side = new Side(schema, file, {});
  const top = [own(schema, '$id'), own(schema, 'id')].filter((id) => typeof id === 'string' && !isUrl(id) && split(id)[0] !== '') as string[];
  // Without a relative one at the top, the names start from the path of the file for every reader.
  const from = top.length > 0 ? new Side(schema, '', {}) : side;
  const ids = [...side.rootDoc.ids.keys()].filter((id) => id !== fileUrl(file));
  const legacy = own(schema, 'id');
  const known = typeof legacy === 'string' && isUrl(legacy) ? readings(addressOf(legacy)) : [];
  return {
    ids: known.length === 1 ? [...ids, ...known] : ids,
    hidden: [...side.hiddenNames(), ...known],
    top,
    whole: [...from.rootDoc.ids.keys(), ...from.hiddenNames()].filter((id) => fileOf(id)).map(topOf),
    crowded: side.crowded || from.crowded,
  };
}

export function diffSchemas(oldSchema: unknown, newSchema: unknown, opts: SchemaDiffOptions = {}): Change[] {
  if (opts.definitions !== undefined && opts.definitions !== 'public') throw new Error(`Unknown definitions mode ${JSON.stringify(opts.definitions)}. Use "public".`);
  const publicDefs = opts.definitions === 'public';
  const file = opts.file ?? '';
  const label = opts.label ?? file;
  if (oldSchema === undefined) return [];
  if (newSchema === undefined) return [change('JS016', label, '', 'The schema file was removed.')];
  try {
    if (selfContained(oldSchema) && selfContained(newSchema) && deepEqual(oldSchema, newSchema)) return [];
    const old = new Side(oldSchema, opts.oldFile ?? file, opts.old ?? {}).rootDoc.root;
    const now = new Side(newSchema, file, opts.now ?? {}).rootDoc.root;
    for (const { ctx } of [old, now]) ctx.side.explore();
    // Definitions nothing in this file uses may still be used from outside it.
    const used = reached(old);
    const unused = definitions(old).filter((d) => !used.has(placeOf(d.node)));
    const prover = new Prover([old, ...unused.map((d) => d.node)], () => old.ctx.side.unevaluated);
    const differ = new Differ(prover);
    let found = [...differ.diff(old, now)];

    const nextOf = ({ path }: { path: string[] }): Node | undefined =>
      locate(now, path) ?? locate(now, path.with(-2, path.at(-2) === '$defs' ? 'definitions' : '$defs'));
    const pairKey = (a: Node, b: Node): string => `${placeOf(a.ctx.side.enter(a.v, a.ctx))}:${placeOf(b.ctx.side.enter(b.v, b.ctx))}`;
    const stopAt = publicDefs
      ? new Set(
          unused.flatMap((d) => {
            const next = nextOf(d);
            return next === undefined ? [] : [pairKey(d.node, next)];
          }),
        )
      : undefined;
    const defDiffer = publicDefs ? new Differ(prover, stopAt) : differ;

    for (const d of unused) {
      const { node, path } = d;
      const at = ptr(...path);
      const name = path.at(-1) as string;
      const next = nextOf(d);
      if (next === undefined) {
        if (publicDefs) found.push({ rule: 'JS022', pointer: at, message: `Definition ${show(name)} was removed.` });
        else found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} was removed. Nothing in this file uses it, but another file might.` });
        continue;
      }
      const inside = publicDefs ? defDiffer.diffDefinition(node, next) : differ.diff(node, next);
      if (publicDefs || inside.every((f) => classOf(f) === 'safe')) found.push(...inside.map((f) => ({ ...f, pointer: at + f.pointer })));
      else found.push({ rule: 'JS900', pointer: at, message: `Definition ${show(name)} changed. Nothing in this file uses it, but another file might.` });
    }
    if (differ.redrafted && !found.some((f) => ['breaking', 'unknown'].includes(classOf(f)))) found.push({ rule: 'JS900', pointer: '', message: 'A file is read by another draft than before, and the tool does not know what that changes.' });
    const doubt = old.ctx.side.doubt ?? now.ctx.side.doubt;
    if (doubt !== undefined) found = onlyWhatBreaks(found, doubt, sameFiles(old.ctx.side, now.ctx.side) && sameContent(old.ctx.side, now.ctx.side));
    return found.map((f) => change(f.rule, label, f.pointer, f.message, f.proof, f.cls));
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return [change('JS900', label, '', 'The schema is nested too deeply to compare.')];
  }
}

export function diffJsonSchema(
  oldSchema: unknown,
  newSchema: unknown,
  opts: { file?: string; resolveOld?: RefResolver; resolveNew?: RefResolver; definitions?: 'public' } = {},
): Change[] {
  return diffSchemas(oldSchema, newSchema, {
    ...(opts.file === undefined ? {} : { file: opts.file }),
    old: { resolve: opts.resolveOld },
    now: { resolve: opts.resolveNew },
    ...(opts.definitions === undefined ? {} : { definitions: opts.definitions }),
  });
}
