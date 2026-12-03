import { type Change, type RefResolver } from './types.js';
export interface SchemaDiffOptions {
    file?: string;
    /** Path in the old revision, when the file was renamed. */
    oldFile?: string;
    resolveOld?: RefResolver;
    resolveNew?: RefResolver;
    /** Name printed in the result, when it differs from the path used to resolve `$ref`. */
    label?: string;
}
export declare function diffSchemas(oldSchema: unknown, newSchema: unknown, opts?: SchemaDiffOptions): Change[];
export declare function diffJsonSchema(oldSchema: unknown, newSchema: unknown, opts?: {
    file?: string;
    resolveOld?: RefResolver;
    resolveNew?: RefResolver;
}): Change[];
