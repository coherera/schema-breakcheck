import { type Change } from './types.js';
export type YamlResult = {
    ok: true;
    value: unknown;
} | {
    ok: false;
    reason: string;
};
/** YAML 1.2 plus merge keys, so `yes`, `y` and `on` stay distinct strings. Repeated keys: the last one wins, as in dbt. */
export declare function parseYaml(text: string): YamlResult;
export declare function isYaml(path: string): boolean;
export declare function isProjectFile(path: string): boolean;
/** Does this YAML describe models? A file that cannot be parsed is judged on its text. */
export declare function describesModels(text: string | undefined): boolean;
/** Both sides are maps from a file path to its text. Anything else is refused: no finding would read as `safe`. */
export declare function diffDbt(oldFiles: Record<string, string>, newFiles: Record<string, string>): Change[];
