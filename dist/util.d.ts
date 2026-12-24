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
/** The top of the repository, as a base. */
export declare const TOP = "repo:///";
/** The same without what climbs out of the repository, as for a reader who knows of nothing above the top. */
export declare const topOf: (url: string) => string;
/**
 * What a reference stands for, without its fragment. `forms`: before it is put into its normal form, for whoever knows it by one of these. When it has no single
 * address, `readings` holds what it may stand for, and nobody may take it for a reference that leaves the repository.
 */
export type Address = {
    sure: true;
    url: string;
    forms: string[];
} | {
    sure: false;
    readings: [string, ...string[]];
    forms: string[];
};
/**
 * The address of a reference, an `$id` or a file name, resolved by RFC 3986, section 5.2, for every scheme: also for
 * those that the URL class cannot start from, such as `urn:`, `tag:` and `classpath:`. Two of them are the same when
 * these are equal, and every comparison in this tool is one of these. See also `roughUrl`.
 *
 * There is no single address when the text is not well-formed; when the URL class, which many readers use, gets to
 * another one, as for `http:b` or `urn:a/../b`; when the result would read as something else, as `x:` and `//b` do; and
 * when it ends in an empty name, or has one and also dots to remove, as in `a//` and `a//b/../c`: ajv drops the empty name.
 */
export declare function addressOf(ref: string, base?: string): Address;
/** Everything that an address may be. The first is what the RFC makes of it. */
export declare const readings: (a: Address) => [string, ...string[]];
/** Does a reference that starts from here depend on who reads it? `a/..` is `/`, and not every reader makes that of it first. */
export declare const isVague: (id: string, to: Address) => boolean;
/** Two addresses that are not the same may still be meant to be: then these are equal. It takes what `readings` returns. */
export declare function roughUrl(url: string): string;
