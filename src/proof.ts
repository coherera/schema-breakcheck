import type { Node } from './json-schema.js';
import { disjoint, matches } from './pattern.js';
import { isObj, own, show, type Obj } from './util.js';

/*
 * Whether an added property is safe. The answer is no unless there is a proof, and this file is where the proof is made.
 *
 * The convention in docs/RULES.md covers an added property when the old schema treats it like every other property that
 * it does not name: the answer stays the same with any other value and with any other such name. The walk below goes from
 * the root of the old schema to every place where the object can stand, and keeps every schema that applies to the same
 * object, whichever keyword brings it in.
 *
 * The proof: a schema made only of the keywords in ALLOWED says the same about an object before and after such a
 * property changes its value or its name. Each keyword there either says nothing about objects, or is named with the
 * reason beside it, and the answer of a schema is made of the answers of its keywords. When that holds for every schema
 * that applies to the object, it holds for the schemas of all values around it, because they see the object only through
 * those, or through const, enum and uniqueItems, which look inside a value and are followed on their own.
 *
 * So these are lists of what is allowed. A keyword that is on none of them makes the answer unknown, and nothing here
 * tries to tell a harmless pattern, count or condition from a harmful one.
 */

/** Validators ignore these. Any other x- keyword can mean something to somebody: the Kubernetes API server enforces some of its own. */
const ANNOTATIONS = new Set(['title', 'description', 'examples', 'default', '$comment', 'deprecated', 'readOnly', 'writeOnly', 'markdownDescription']);
/** Those of editors: IntelliJ, Taplo and Tombi. */
const EDITOR_X = /^x-(intellij|taplo|tombi)(-|$)/;
export const isAnnotation = (k: string): boolean => ANNOTATIONS.has(k) || EDITOR_X.test(k);

/** Editors and generators of types read these, and no validator does: those of Visual Studio Code and json-schema-to-typescript. */
const EDITOR = ['enumDescriptions', 'markdownEnumDescriptions', 'defaultSnippets', 'deprecationMessage', 'errorMessage', 'patternErrorMessage', 'doNotSuggest', 'suggestSortText', 'allowComments', 'allowTrailingCommas', 'tsType', 'tsEnumNames'];

/** These give every object the same answer, whatever properties it has. So does an annotation. */
const SAME_FOR_OBJECTS = new Set([
  // They say nothing about data.
  '$schema', '$id', 'id', '$anchor', '$dynamicAnchor', '$recursiveAnchor', '$vocabulary', '$defs', 'definitions',
  // It looks at the type of a value, and these look at a number or a string.
  'type', 'multipleOf', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'pattern', 'format',
  'contentEncoding', 'contentMediaType', 'contentSchema',
  // They look at an array.
  'items', 'prefixItems', 'additionalItems', 'unevaluatedItems', 'contains', 'uniqueItems', 'minItems', 'maxItems', 'minContains', 'maxContains',
  ...EDITOR,
]);
/** May stand beside unevaluatedProperties or unevaluatedItems when these are compared: they evaluate nothing, or what they evaluate is known. */
const EVALUATES_KNOWN = new Set([...SAME_FOR_OBJECTS, 'properties', 'patternProperties', 'additionalProperties', 'unevaluatedProperties', 'required', 'dependentRequired', 'propertyNames', 'minProperties', 'maxProperties', 'const', 'enum', 'not']);
export const evaluatesKnown = (k: string, ignored?: ReadonlySet<string>): boolean => EVALUATES_KNOWN.has(k) || isAnnotation(k) || (ignored?.has(k) ?? false);
/**
 * What may apply to an object that a property is added to. `properties` and `required` only when they do not have the
 * name, `additionalProperties` only when it allows everything. The others here pass on what other schemas say, and
 * those are looked at too.
 */
const ALLOWED = new Set([...SAME_FOR_OBJECTS, '$ref', 'allOf', 'anyOf', 'oneOf', 'properties', 'required', 'additionalProperties']);
/** The keywords that may stand between the root and that object. */
const WAY = new Set(['$ref', 'allOf', 'anyOf', 'oneOf', 'properties', 'patternProperties', 'additionalProperties', 'items', 'prefixItems', 'additionalItems']);
/** The walk knows which schemas these apply to which value. Around the object, any keyword that is on neither list makes the answer unknown. */
const FOLLOWED = new Set([
  '$ref', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentSchemas', 'dependencies',
  'properties', 'patternProperties', 'additionalProperties', 'unevaluatedProperties', 'propertyNames', 'required', 'dependentRequired', 'minProperties', 'maxProperties',
  'items', 'prefixItems', 'additionalItems', 'unevaluatedItems', 'contains', 'uniqueItems', 'const', 'enum',
]);
const COMBINED = ['allOf', 'anyOf', 'oneOf'];
/** More places than this and the answer is unknown. A schema of 20 MB stays far below it. */
const MAX_STEPS = 400_000;

/** Something that applies to the value the walk stands at. */
interface Judge {
  key: string;
  /** The keywords of this schema that do not lead to another schema for the same value. */
  schema?: Node;
  /** A value in `const` or `enum`, or the part of it that belongs here. */
  value?: unknown;
  /** The old schema accepts data only if this does. */
  sure: boolean;
}
interface Place {
  here: Node;
  others: Judge[];
  /** Accepting more here can only make the whole schema accept more. */
  upward: boolean;
  /** Why something here cannot be evaluated. */
  blind: string | undefined;
  /** The first keyword on the way here that is not on the list. */
  off: string | undefined;
}
/** Which children of a value: the one with this name, those whose name may be one of these, or the items. */
type Step = { name: string } | { may: (name: string) => boolean; pattern?: string } | 'items';
type Answer = { proof: Proof } | { why: string };
export type Proof = 'annotation' | 'not allowed before' | 'accepts all that was accepted' | 'convention';

const list = (v: unknown): unknown[] => (Array.isArray(v) ? (v as unknown[]) : []);

/** `true`, or a schema that only has annotations. */
function anything(v: unknown, ignores: (k: string) => boolean): boolean {
  return v === true || (isObj(v) && Object.keys(v).every(ignores));
}

export class Prover {
  /** By object, and not by the meaning it has in one place: a property that is added to an alias is added in all of them. */
  private places = new Map<object, Place[]>();
  private seen = new Set<string>();
  /** For values in `const` and `enum`, which mean the same everywhere. For schemas see Side.place. */
  private ids = new Map<unknown, number>();
  private steps = 0;
  /** Why no added property can be proven safe in this schema. */
  private lost: string | undefined;
  private ignores: (k: string) => boolean;

  /** `unevaluated`: does the schema use unevaluatedProperties or unevaluatedItems anywhere? */
  constructor(private roots: Node[], private unevaluated: () => boolean, private ignored: ReadonlySet<string> = new Set()) {
    this.ignores = (k) => isAnnotation(k) || this.ignored.has(k);
  }

  /**
   * May a property with this name be added to `site`, an object of the old schema? `how` says what is known about the
   * object itself: `closed`, it did not allow the name; `included`, every value it allowed under the name is still
   * allowed; `open`, it allowed the name and any value.
   */
  added(site: unknown, name: string, how: 'closed' | 'included' | 'open'): Answer {
    if (this.places.size === 0 && this.lost === undefined) for (const root of this.roots) this.visit(root, [], true, undefined, undefined);
    if (this.lost !== undefined) return { why: this.lost };
    const places = isObj(site) ? this.places.get(site) : undefined;
    if (!places) return { why: 'The old schema has no object there that the property could be added to' };
    // Whatever stands around it: the object accepts all it accepted before, and all of this only passes that on.
    if (how !== 'open' && places.every((p) => p.upward)) return { proof: how === 'closed' ? 'not allowed before' : 'accepts all that was accepted' };
    // The convention is about an open object that nothing else speaks about.
    if (how !== 'open') return { why: 'The object stands inside a keyword that turns the answer around' };
    const itself = new Map<string, Judge>();
    this.put((places[0] as Place).here, true, itself);
    for (const { others, blind, off } of places) {
      const why = blind ?? (off === undefined ? this.judged([...others, ...itself.values()], name) : `The object stands inside ${off}`);
      if (why !== undefined) return { why };
    }
    return { proof: 'convention' };
  }

  private id(v: unknown): number {
    const known = this.ids.get(v);
    if (known !== undefined) return known;
    this.ids.set(v, this.ids.size);
    return this.ids.size - 1;
  }

  private enter(v: unknown, from: Node): Node {
    return from.ctx.side.enter(v, from.ctx);
  }

  /** The schemas that `n` applies to the same value, each with how. */
  private inPlace(n: Node): { to: Node; k: string; keeps: boolean; upward: boolean }[] {
    const v = n.v as Obj;
    const out: { to: Node; k: string; keeps: boolean; upward: boolean }[] = [];
    const add = (sub: unknown, k: string, keeps: boolean, upward: boolean): void => void out.push({ to: this.enter(sub, n), k, keeps, upward });
    if (typeof v.$ref === 'string') {
      const target = n.ctx.side.resolve(v.$ref, n.ctx);
      if (target) out.push({ to: target.ctx.side.enter(target.v, target.ctx), k: '$ref', keeps: true, upward: true });
    }
    for (const sub of list(own(v, 'allOf'))) add(sub, 'allOf', true, true);
    for (const sub of list(own(v, 'anyOf'))) add(sub, 'anyOf', !this.unevaluated(), true);
    for (const sub of list(own(v, 'oneOf'))) add(sub, 'oneOf', false, false);
    for (const k of ['not', 'if']) if (Object.hasOwn(v, k)) add(v[k], k, false, false);
    for (const k of ['then', 'else']) if (Object.hasOwn(v, k)) add(v[k], k, false, true);
    for (const k of ['dependentSchemas', 'dependencies']) for (const sub of isObj(own(v, k)) ? Object.values(v[k] as Obj) : []) if (!Array.isArray(sub)) add(sub, k, false, true);
    return out;
  }

  /** The first keyword of this one schema that the walk cannot evaluate. */
  private unreadable(n: Node): string | undefined {
    for (const [k, x] of Object.entries(n.v as Obj)) {
      if ((SAME_FOR_OBJECTS.has(k) && !FOLLOWED.has(k)) || this.ignores(k)) continue;
      if (!FOLLOWED.has(k)) return `The tool does not know whether ${show(k)} says something about it`;
      const form =
        k === '$ref' ? typeof x === 'string'
        : ['properties', 'patternProperties', 'dependentSchemas', 'dependencies', 'dependentRequired'].includes(k) ? isObj(x)
        : [...COMBINED, 'prefixItems', 'required', 'enum'].includes(k) ? Array.isArray(x)
        : k === 'items' ? isObj(x) || Array.isArray(x) || typeof x === 'boolean'
        : k === 'uniqueItems' ? typeof x === 'boolean'
        : k === 'minProperties' || k === 'maxProperties' ? typeof x === 'number'
        : k === 'const' || isObj(x) || typeof x === 'boolean';
      if (!form) return `${k} does not have the form it should have`;
      if (k === '$ref' && !n.ctx.side.resolve(x as string, n.ctx)) return `$ref ${show(x)} cannot be resolved inside the repository, so the tool does not know whether it says something about it`;
    }
    return undefined;
  }

  /** All that this schema applies to the same value: itself, and what its keywords bring in. */
  private all(n: Node, sure: boolean, into: Map<string, Judge>, seen: Set<string>): string | undefined {
    const key = `${n.ctx.side.place(n)}${sure}`;
    if (!isObj(n.v) || seen.has(key)) return undefined;
    seen.add(key);
    this.step();
    let blind = this.unreadable(n);
    this.put(n, sure, into);
    for (const s of this.inPlace(n)) blind = this.all(s.to, sure && s.keeps && s.k !== 'anyOf', into, seen) ?? blind;
    return blind;
  }

  private put(n: Node, sure: boolean, into: Map<string, Judge>): void {
    const key = `${n.ctx.side.place(n)}${sure ? '!' : ''}`;
    if (Object.keys(n.v as Obj).some((k) => FOLLOWED.has(k))) into.set(key, { key, schema: n, sure });
    this.putValues(n.v, into);
  }

  private putValues(schema: unknown, into: Map<string, Judge>): void {
    for (const v of [own(schema, 'const'), ...list(own(schema, 'enum'))]) this.putValue(v, into);
  }

  /** A number or a string in `const` or `enum` has no properties, so only what holds something is kept. */
  private putValue(v: unknown, into: Map<string, Judge>): void {
    if (typeof v !== 'object' || v === null) return;
    const key = `=${this.id(v)}`;
    into.set(key, { key, value: v, sure: false });
  }

  private step(): void {
    if (++this.steps > MAX_STEPS) this.lost = 'The schema is too large to look at everything that could say something about it';
  }

  private visit(n: Node, others: Judge[], upward: boolean, blindAbove: string | undefined, off: string | undefined): void {
    if (this.lost !== undefined || !isObj(n.v)) return;
    this.step();
    const key = `${n.ctx.side.place(n)} ${upward} ${blindAbove ?? ''} ${off ?? ''} ${others.map((o) => o.key).sort().join()}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    // A dynamic reference can lead to any schema with that anchor, also back to one that is looked at here.
    for (const k of ['$dynamicRef', '$recursiveRef']) if (Object.hasOwn(n.v, k)) this.lost = `${k} can lead to different places, so the tool cannot tell what says something about it`;

    let blind = blindAbove ?? this.unreadable(n);
    const subs = this.inPlace(n);
    const brought = subs.map((s) => {
      const into = new Map<string, Judge>();
      const why = this.all(s.to, upward && s.keeps && s.k !== 'anyOf', into, new Set());
      return { into, why };
    });
    const together = new Map<string, Judge>();
    for (const b of brought) {
      blind ??= b.why;
      for (const [k, j] of b.into) together.set(k, j);
    }
    const beside = [...others, ...together.values()];
    this.places.set(n.v, [...(this.places.get(n.v) ?? []), { here: n, others: beside, upward, blind, off }]);

    // Into each schema for the same value, with all the rest beside it.
    subs.forEach((s, i) => {
      const rest = new Map<string, Judge>();
      let why = blindAbove ?? this.unreadable(n);
      subs.forEach((t, j) => {
        // Data that only the changed branch of anyOf accepts does not meet the other branches.
        if (i === j || (s.k === 'anyOf' && t.k === 'anyOf' && upward && s.keeps)) return;
        why ??= brought[j]?.why;
        for (const [k, x] of brought[j]?.into ?? []) rest.set(k, x);
      });
      this.put(n, upward, rest);
      this.visit(s.to, [...new Map([...others, ...rest.values()].map((o) => [o.key, o])).values()], upward && s.upward, why, off ?? (WAY.has(s.k) ? undefined : s.k));
    });

    // Into the parts of the value. What this schema's own const and enum say about a part goes with it.
    const v = n.v;
    const values = new Map<string, Judge>();
    this.putValues(v, values);
    const into = (sub: unknown, k: string, step: Step, up = true): void => {
      const found = new Map<string, Judge>();
      let why = blind;
      const same = this.parts({ key: '', schema: n, sure: upward }, step, found, k, sub);
      why ??= same;
      for (const o of [...beside, ...values.values()]) why ??= this.parts(o, step, found);
      this.visit(this.enter(sub, n), [...found.values()], upward && up, why, off ?? (WAY.has(k) ? undefined : k));
    };
    const props = isObj(own(v, 'properties')) ? (v.properties as Obj) : {};
    const patterns = isObj(own(v, 'patternProperties')) ? (v.patternProperties as Obj) : {};
    for (const [name, sub] of Object.entries(props)) into(sub, 'properties', { name });
    for (const [p, sub] of Object.entries(patterns)) into(sub, 'patternProperties', { may: (x) => matches(p, x) !== false, pattern: p });
    const undeclared = (x: string): boolean => !Object.hasOwn(props, x) && !Object.keys(patterns).some((p) => matches(p, x) === true);
    for (const k of ['additionalProperties', 'unevaluatedProperties']) if (Object.hasOwn(v, k)) into(v[k], k, { may: undeclared });
    for (const k of ['items', 'prefixItems', 'additionalItems', 'unevaluatedItems']) for (const sub of Array.isArray(own(v, k)) ? list(v[k]) : Object.hasOwn(v, k) ? [v[k]] : []) into(sub, k, 'items');
    if (Object.hasOwn(v, 'contains')) into(v.contains, 'contains', 'items', false);
  }

  /** What a judge applies to these children of the value. `but`: leave out this subschema of this keyword, which is the way the walk goes. */
  private parts(judge: Judge, step: Step, into: Map<string, Judge>, way?: string, but?: unknown): string | undefined {
    if (!judge.schema) {
      const v = judge.value;
      const inside = step === 'items' ? list(v) : !isObj(v) ? [] : 'name' in step ? [own(v, step.name)] : Object.entries(v).filter(([k]) => step.may(k)).map(([, x]) => x);
      for (const x of inside) this.putValue(x, into);
      return undefined;
    }
    const n = judge.schema;
    const v = n.v as Obj;
    let blind: string | undefined;
    const add = (sub: unknown, sure = judge.sure): void => {
      if (sub !== but) blind = this.all(this.enter(sub, n), sure, into, new Set()) ?? blind;
    };
    if (step === 'items') {
      if (own(v, 'uniqueItems') === true && !judge.sure) blind = 'uniqueItems compares whole items inside a keyword that can turn the answer around';
      // What one of these keywords covers, the next one does not judge.
      const later: Record<string, string[]> = { items: ['additionalItems', 'unevaluatedItems'], prefixItems: ['unevaluatedItems'], additionalItems: ['items', 'unevaluatedItems'], unevaluatedItems: ['items', 'additionalItems'] };
      for (const k of ['items', 'prefixItems', 'additionalItems', 'unevaluatedItems']) {
        if (!Object.hasOwn(v, k) || (way !== undefined && later[way]?.includes(k))) continue;
        for (const sub of Array.isArray(v[k]) ? list(v[k]) : [v[k]]) add(sub);
      }
      if (Object.hasOwn(v, 'contains')) add(v.contains, false);
      return blind;
    }
    const props = isObj(own(v, 'properties')) ? (v.properties as Obj) : {};
    const patterns = Object.entries(isObj(own(v, 'patternProperties')) ? (v.patternProperties as Obj) : {});
    let covered = false;
    if ('name' in step) {
      if (Object.hasOwn(props, step.name)) add(props[step.name]);
      covered = Object.hasOwn(props, step.name);
      if (way !== 'additionalProperties' && way !== 'unevaluatedProperties') {
        for (const [p, sub] of patterns) {
          const hit = matches(p, step.name);
          if (hit !== false) add(sub);
          covered ||= hit === true;
        }
      }
    } else {
      for (const [name, sub] of Object.entries(props)) if (step.may(name)) add(sub);
      if (way !== 'additionalProperties' && way !== 'unevaluatedProperties') for (const [p, sub] of patterns) if (step.pattern === undefined || !disjoint(p, step.pattern)) add(sub);
      // The way through a pattern: the same schema's rules for undeclared names do not apply to a name the pattern matches.
      covered = way !== undefined;
    }
    if (!covered) for (const k of ['additionalProperties', 'unevaluatedProperties']) if (Object.hasOwn(v, k)) add(v[k]);
    return blind;
  }

  /** Why the convention does not hold: something that applies to the object is not on the list of what may. */
  private judged(judges: Judge[], name: string): string | undefined {
    for (const j of judges) {
      if (!j.schema) {
        if (isObj(j.value)) return 'const or enum around the object says what is in it';
        continue;
      }
      const v = j.schema.v as Obj;
      if (own(own(v, 'properties'), name) !== undefined || list(own(v, 'required')).includes(name)) return 'Another part of the schema that applies to the same object already declares or requires the added property';
      const k = Object.keys(v).find((x) => !(ALLOWED.has(x) || this.ignores(x)) || (x === 'additionalProperties' && !anything(v[x], this.ignores)));
      if (k !== undefined) return `${show(k)} also applies to that object, and it can treat one undeclared property differently from another`;
    }
    return undefined;
  }
}
