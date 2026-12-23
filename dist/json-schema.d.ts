import { type Change, type RefResolver } from './types.js';
/** Where a schema lives: needed to resolve the `$ref`s inside it, in its own revision. */
interface Ctx {
    side: Side;
    file: string;
    /** Base URI: `repo:///<file>`, or the nearest enclosing `$id`. */
    base: string;
    /** The schema that `#/...` points into. */
    root: unknown;
    /** Draft 7 and older: keywords next to `$ref` are ignored. */
    legacy: boolean;
}
export interface Node {
    v: unknown;
    ctx: Ctx;
}
interface Doc {
    root: Node;
    ids: Map<string, Node>;
    anchors: Map<string, Node>;
}
/** How to find files of one revision. */
export interface Finder {
    resolve?: RefResolver | undefined;
    /** The path of the file that has this URL as its `$id`. */
    find?: ((uri: string) => string | undefined) | undefined;
    /** For a target that is there but cannot be read: something that changes when it changes. */
    stamp?: ((uri: string, path: string | undefined) => string) | undefined;
}
declare class Side {
    private finder;
    private docs;
    readonly rootDoc: Doc;
    /** Some schema read so far uses unevaluatedProperties or unevaluatedItems. */
    unevaluated: boolean;
    private legacy;
    /** A schema read so far is of a draft before 6, or may be: it uses `id`, which names a schema there and says nothing in a later draft. */
    old: boolean;
    private modern;
    constructor(schema: unknown, file: string, finder: Finder);
    /** The context that applies inside `v`: an `$id` starts a new base. */
    enter(v: unknown, ctx: Ctx): Node;
    private fileBase;
    private index;
    private load;
    /** Where the target of a `$ref` may be: the file with that `$id`, the path next to this file, or the path from the top of the repository. */
    private places;
    private relative;
    /** Differs between the revisions when an unreadable target in the repository changed. Empty for an external one. */
    stamp(ref: string, ctx: Ctx): string;
    resolve(ref: string, ctx: Ctx): Node | undefined;
}
export interface SchemaDiffOptions {
    file?: string;
    /** Path in the old revision, when the file was renamed. */
    oldFile?: string;
    old?: Finder;
    now?: Finder;
    /** Name printed in the result, when it differs from the path used to resolve `$ref`. */
    label?: string;
}
export declare function idsOf(schema: unknown, file: string): string[];
export declare function diffSchemas(oldSchema: unknown, newSchema: unknown, opts?: SchemaDiffOptions): Change[];
export declare function diffJsonSchema(oldSchema: unknown, newSchema: unknown, opts?: {
    file?: string;
    resolveOld?: RefResolver;
    resolveNew?: RefResolver;
}): Change[];
export {};
