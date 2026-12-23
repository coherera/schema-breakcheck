export type ChangeClass = 'breaking' | 'warning' | 'safe' | 'unknown';
export type Change = {
    rule: string;
    class: ChangeClass;
    file: string;
    pointer: string;
    message: string;
    /** Why the change is safe, in the words of docs/RULES.md. Every safe change has it, and no other change does. */
    proof?: string;
};
/**
 * Returns the parsed JSON document at `path`, or undefined when there is none.
 * `path` is the `$ref` file part already joined to the folder of the file that holds the `$ref`
 * (`fromFile`), for example `schemas/common.json`, or the absolute URL when the `$ref` leads to one.
 */
export type RefResolver = (path: string, fromFile: string) => unknown;
export type Summary = {
    class: 'breaking' | 'unknown' | 'warning' | 'safe';
    counts: Record<string, number>;
};
/** Most serious first. */
export declare const CLASS_ORDER: readonly ['breaking', 'unknown', 'warning', 'safe'];
/** The class of every rule in docs/RULES.md with a fixed class. JS018 and JS020 take theirs from the change. A test compares this table with that file. */
export declare const RULES: Readonly<Record<string, ChangeClass>>;
/** The one place that calls a change safe, and it does so only for a proof. `cls`: for the rules whose class depends on the change. */
export declare function classFor(rule: string, proof: string | undefined, cls?: ChangeClass | undefined): ChangeClass;
export declare function change(rule: string, file: string, pointer: string, message: string, proof?: string, cls?: ChangeClass): Change;
export declare function summarize(changes: Change[]): Summary;
