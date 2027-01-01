import { type Finder } from './json-schema.js';
import { type Change, type Summary } from './types.js';
export interface Report extends Summary {
    /** The most serious class, or `no-files` when there was nothing to check. */
    result: Summary['class'] | 'no-files';
    changes: Change[];
    checked: number;
    found: number;
    skipped: {
        file: string;
        reason: string;
    }[];
    notes: string[];
}
export interface CheckOptions {
    cwd: string;
    base?: string | undefined;
    head?: string | undefined;
    schemas?: string[] | undefined;
    dbt?: string[] | undefined;
    ignoreKeywords?: readonly string[] | undefined;
}
type Parsed = {
    ok: true;
    value: unknown;
    bigNumbers: string[];
    odd: string[];
    short?: Map<string, boolean>;
} | {
    ok: false;
    reason: string;
};
export declare function parseJson(text: string): Parsed;
/** A schema file, by its name: YAML, or else JSON. */
export declare function parseSchema(text: string, path: string): Parsed;
/**
 * Can some key in this JSON or YAML be `$id` or `id`? It only saves the time to parse a file, and the parser decides. A key
 * has its letters in the text next to each other and as a word of their own, wherever that is, or there is a backslash.
 */
export declare const mayHaveId: (text: string) => boolean;
/** Reads `$ref` targets of one revision, and remembers the numbers in them that need an exact comparison. */
export declare class Targets implements Finder {
    private read;
    private list;
    private mark;
    private parsed;
    private ids;
    /** For a name that no file is known by: the files that have it somewhere else. */
    private hidden;
    /** By roughUrl: the files that have it, as a name or as their path. */
    private rough;
    /** The same for a relative `$id` of a whole file, as it is written. */
    private written;
    /** By name: the files that have it for a reader who takes a relative `$id` at the top of a file for the whole name. */
    private wholes;
    /** Files with more names than the tool looks at. */
    private crowded;
    private used;
    /** What `content` answers. */
    private all;
    /**
     * `read` returns the text of a file, `list` the files that may have an `$id`, and `mark` something that changes
     * with a target that `read` cannot return, such as a submodule.
     */
    constructor(read: (path: string) => string | undefined, list: () => string[], mark?: (path: string) => string);
    private get;
    resolve: (path: string) => unknown;
    private index;
    claims: (uri: string) => string[];
    tucked: (uri: string) => string[];
    private contents;
    find: (uri: string) => string | undefined;
    whole: (uri: string) => string[];
    copies: (uri: string) => string[];
    maybe: (ref: string, uri: string, path: string | undefined) => string[];
    stamp: (uri: string, path: string | undefined) => string;
    content: () => string;
    /** Numbers JavaScript would round, and what is odd, in the files read since the last call. */
    take(): {
        bigNumbers: string[];
        odd: string[];
        short: Map<string, boolean>;
    };
}
export declare function runCheck(opts: CheckOptions): Report;
/** Two files on disk, outside git. */
export declare function runDiff(oldPath: string, newPath: string, cwd: string, ignoreKeywords?: readonly string[]): Report;
export declare function exitCode(r: Report, strict: boolean): 0 | 1 | 2;
export {};
