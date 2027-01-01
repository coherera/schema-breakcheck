import type { Node } from './json-schema.js';
export declare const isAnnotation: (k: string) => boolean;
export declare const evaluatesKnown: (k: string, ignored?: ReadonlySet<string>) => boolean;
type Answer = {
    proof: Proof;
} | {
    why: string;
};
export type Proof = 'annotation' | 'not allowed before' | 'accepts all that was accepted' | 'convention';
export declare class Prover {
    private roots;
    private unevaluated;
    private ignored;
    /** By object, and not by the meaning it has in one place: a property that is added to an alias is added in all of them. */
    private places;
    private seen;
    /** For values in `const` and `enum`, which mean the same everywhere. For schemas see Side.place. */
    private ids;
    private steps;
    /** Why no added property can be proven safe in this schema. */
    private lost;
    private ignores;
    /** `unevaluated`: does the schema use unevaluatedProperties or unevaluatedItems anywhere? */
    constructor(roots: Node[], unevaluated: () => boolean, ignored?: ReadonlySet<string>);
    /**
     * May a property with this name be added to `site`, an object of the old schema? `how` says what is known about the
     * object itself: `closed`, it did not allow the name; `included`, every value it allowed under the name is still
     * allowed; `open`, it allowed the name and any value.
     */
    added(site: unknown, name: string, how: 'closed' | 'included' | 'open'): Answer;
    private id;
    private enter;
    /** The schemas that `n` applies to the same value, each with how. */
    private inPlace;
    /** The first keyword of this one schema that the walk cannot evaluate. */
    private unreadable;
    /** All that this schema applies to the same value: itself, and what its keywords bring in. */
    private all;
    private put;
    private putValues;
    /** A number or a string in `const` or `enum` has no properties, so only what holds something is kept. */
    private putValue;
    private step;
    private visit;
    /** What a judge applies to these children of the value. `but`: leave out this subschema of this keyword, which is the way the walk goes. */
    private parts;
    /** Why the convention does not hold: something that applies to the object is not on the list of what may. */
    private judged;
}
export {};
