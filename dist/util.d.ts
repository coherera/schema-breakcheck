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
