export type Obj = Record<string, unknown>;
export declare function isObj(v: unknown): v is Obj;
/** Own property only, so a schema key such as "constructor" never reaches Object.prototype. */
export declare function own(o: unknown, key: string): unknown;
/** One string per value, the same for two values exactly when they are deeply equal (key order ignored). */
export declare function canon(v: unknown): string;
export declare function deepEqual(a: unknown, b: unknown): boolean;
export declare function clip(s: string, max: number): string;
/** A value as it appears in a message. */
export declare function show(v: unknown): string;
export declare function showList(values: unknown[]): string;
export declare function ptr(...parts: string[]): string;
export declare function inSkippedDir(path: string): boolean;
/** Globs: `**`, `*`, `?` and `{a,b}`. Everything else is literal. */
export declare function globToRegExp(glob: string): RegExp;
export declare const isUrl: (s: string) => boolean;
/** Percent-decoding. What is no valid encoding stays as it is. */
export declare function decode(s: string): string;
export declare const fileUrl: (path: string) => string;
export declare const fileOf: (url: string) => string | undefined;
/**
 * The address that a reference, an `$id` or a file name stands for, in one normal form and without a fragment. Two of
 * them are the same when these are equal, and every comparison in this tool is one of these. See also `roughUrl`.
 */
export declare function urlOf(ref: string, base?: string): string;
/** Two addresses that are not the same may still be meant to be: then these are equal. It takes what `urlOf` returns. */
export declare function roughUrl(url: string): string;
