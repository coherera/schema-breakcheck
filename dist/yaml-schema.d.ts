import { type Document } from 'yaml';
/**
 * A JSON Schema written in YAML. `odd` lists what JSON cannot hold and what YAML readers take in different ways; each
 * entry says where it is and how it is written, so that two revisions can be compared.
 */
export type YamlSchema = {
    ok: true;
    value: unknown;
    odd: string[];
    short: Map<string, boolean>;
    doc: Document;
} | {
    ok: false;
    reason: string;
};
export declare function parseSchemaYaml(text: string): YamlSchema;
/** The same value as a JSON file would hold: no object stands in two places. An alias inside its own anchor has none. */
export declare function asJson(value: unknown): {
    ok: true;
    value: unknown;
} | {
    ok: false;
    reason: string;
};
