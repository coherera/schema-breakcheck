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
}
type Parsed = {
    ok: true;
    value: unknown;
    bigNumbers: string[];
} | {
    ok: false;
    reason: string;
};
export declare function parseJson(text: string): Parsed;
export declare function runCheck(opts: CheckOptions): Report;
/** Two files on disk, outside git. */
export declare function runDiff(oldPath: string, newPath: string, cwd: string): Report;
export declare function exitCode(r: Report, strict: boolean): 0 | 1 | 2;
export {};
