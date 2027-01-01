import { type Change, type RefResolver } from './types.js';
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
/** Keywords defined by JSON Schema drafts (01 through 2020-12, plus hyper-schema schema-level keywords). These cannot be ignored. */
export declare const JSON_SCHEMA_KEYWORDS: ReadonlySet<string>;
export declare const isJsonSchemaKeyword: (keyword: string) => boolean;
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
declare class Side {
    readonly finder: Finder;
    readonly ignored: ReadonlySet<string>;
    private docs;
    /** All that was read, in the order of explore. */
    readonly files: Doc[];
    readonly rootDoc: Doc;
    /** Some schema read so far uses unevaluatedProperties or unevaluatedItems. */
    unevaluated: boolean;
    /** Why the tool may not know everything that judges a value, when there is a reason. Then no change is safe. */
    doubt: string | undefined;
    /** Some object has more names or places than the tool looks at. */
    crowded: boolean;
    /** Some reference has no single address, so it can lead to any file. */
    stray: boolean;
    private surveys;
    private readonly nr;
    private numbers;
    private contexts;
    private numbered;
    private placed;
    /** By the number of an object: the contexts it was seen in. */
    private seenIn;
    /** By its path: a file on its own, with what it leads to. */
    private alone;
    /** By two paths: do these files, which have the same text, mean the same? */
    private copied;
    /** `inherited`: the draft for a file that names none itself. */
    constructor(schema: unknown, file: string, finder: Finder, inherited?: string, ignored?: ReadonlySet<string>);
    readonly ignores: (k: string) => boolean;
    private number;
    /**
     * The key for all that is remembered about a schema. The object alone is not enough: an alias in a YAML file is one
     * object in several places, and what it means depends on the file, the base URI, the schema that `#/...` starts from
     * and the draft. Two places where all of these are the same mean the same, so the way to them is not in the key.
     */
    place(n: Node): string;
    private placeOf;
    /** The context that applies inside `v`: an `$id` starts a new base. */
    enter(v: unknown, ctx: Ctx): Node;
    /**
     * The base inside a schema with this `$id`, for a reader who takes a relative `$id` at the top of a file for the whole
     * name and does not start it from where the file is. Undefined when that is no other base.
     */
    private wholeName;
    /** What a reference or an `$id` in this place stands for. */
    private address;
    private fileBase;
    /** `inherited`: the draft for a file that names none itself. */
    private index;
    /** Looks at every object in a file. It takes a name for a name wherever it stands, because validators do not agree on that. */
    private survey;
    /**
     * The names in this file that only a survey finds. Data has an `id` too, and a list of schemas has their addresses
     * there. So `id` counts only in a file that names a draft, or has `properties` or definitions at the top.
     */
    hiddenNames(): string[];
    private fileName;
    /**
     * Reads every file that this schema leads to, and looks for references that the tool cannot follow although they lead,
     * or may lead, into one of these files. One that leads to none of them is not in doubt: it leaves the repository.
     */
    explore(): void;
    /** Where a reference may lead to, other than to what `resolve` answers. `missing`: it leads into a file that was read, and `resolve` finds nothing there. */
    private elsewhere;
    /** The files that a reference leads to for another reader, when `to` is where it leads here. */
    private otherFiles;
    private docOf;
    /** The same schema, read apart from the others, so that a look at what it leads to does not count as reading that. */
    private apart;
    private sameCopy;
    /** Do two schemas in two files say the same? Equal text does not, when a reference in it leads to something else from the other file. */
    private alike;
    private load;
    /** Where the target of a `$ref` may be: the file with that `$id`, the path next to this file, or the path from the top of the repository. */
    private places;
    private relative;
    /** Differs between the revisions when an unreadable target in the repository changed. Empty for an external one. */
    stamp(ref: string, ctx: Ctx): string;
    resolve(ref: string, ctx: Ctx): Node | undefined;
    /** Follows a JSON pointer. */
    private point;
}
/** Keywords that hold a schema, schemas, a name or a value to compare. */
export declare const LISTED: Set<string>;
export interface SchemaDiffOptions {
    file?: string;
    /** Path in the old revision, when the file was renamed. */
    oldFile?: string;
    old?: Finder;
    now?: Finder;
    /** Name printed in the result, when it differs from the path used to resolve `$ref`. */
    label?: string;
    /** Non-standard keywords to treat like annotations (JS017). JSON Schema keywords are rejected. */
    ignoreKeywords?: readonly string[] | undefined;
}
/**
 * Every URL a document is known by. `hidden`: those of schemas in it that the tool does not find there by name. `top`:
 * the relative URL that the whole file is named by, as it is written. Some validators take that for its name wherever it is.
 */
export declare function idsOf(schema: unknown, file: string): {
    ids: string[];
    hidden: string[];
    top: string[];
    whole: string[];
    crowded: boolean;
};
export declare function diffSchemas(oldSchema: unknown, newSchema: unknown, opts?: SchemaDiffOptions): Change[];
export declare function diffJsonSchema(oldSchema: unknown, newSchema: unknown, opts?: {
    file?: string;
    resolveOld?: RefResolver;
    resolveNew?: RefResolver;
    ignoreKeywords?: readonly string[];
}): Change[];
export {};
