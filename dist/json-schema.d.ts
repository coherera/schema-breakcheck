import { type Change, type RefResolver } from './types.js';
/** How to find files of one revision. */
export interface Finder {
    resolve?: RefResolver | undefined;
    /** The path of the file that has this URL as its `$id`. */
    find?: ((uri: string) => string | undefined) | undefined;
    /** For a target that is there but cannot be read: something that changes when it changes. */
    stamp?: ((uri: string, path: string | undefined) => string) | undefined;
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
/** Every URL a document is known by. */
export declare function idsOf(schema: unknown, file: string): string[];
export declare function diffSchemas(oldSchema: unknown, newSchema: unknown, opts?: SchemaDiffOptions): Change[];
export declare function diffJsonSchema(oldSchema: unknown, newSchema: unknown, opts?: {
    file?: string;
    resolveOld?: RefResolver;
    resolveNew?: RefResolver;
}): Change[];
