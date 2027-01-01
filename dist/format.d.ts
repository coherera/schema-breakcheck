import type { Report } from './check.js';
export declare const MARKER = "<!-- schema-breakcheck -->";
export declare const COMMENT_LIMIT = 60000;
export declare const COREMODELS_LINE = "Meant to make this change? You can see a JSON Schema as a diagram in the free [schema visualizer](https://www.schematica.io/app/json-schema-visualizer?utm_source=schema-breakcheck&utm_medium=oss&utm_campaign=pr-comment). CoreModels keeps a schema's version history, with review and approval on team plans. (Both are made by the company behind this tool.)";
/** Safe in a terminal and in a CI log, where `##[...]` and `::...::` can be commands. */
export declare function plain(s: string): string;
/** A code span: nothing from the pull request can become a link, a mention, HTML or a new line. */
export declare function code(s: string, max?: number): string;
export declare function toText(r: Report): string;
export declare function toJson(r: Report): string;
export declare function toMarkdown(r: Report, limit?: number): string;
/** Is there anything a reviewer should look at? */
export declare function worthAComment(r: Report): boolean;
export declare function toComment(r: Report, coremodelsLink?: boolean): string;
