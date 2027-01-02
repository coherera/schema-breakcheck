import type { Report } from './check.js';
export declare const MARKER = "<!-- schema-breakcheck -->";
export declare const COMMENT_LIMIT = 60000;
export declare const ANNOTATION_LIMIT = 10;
export declare const COREMODELS_LINE = "Meant to make this change? You can see a JSON Schema as a diagram in the free [schema visualizer](https://www.schematica.io/app/json-schema-visualizer?utm_source=schema-breakcheck&utm_medium=oss&utm_campaign=pr-comment). CoreModels keeps a schema's version history, with review and approval on team plans. (Both are made by the company behind this tool.)";
/** Safe in a terminal and in a CI log, where `##[...]` and `::...::` can be commands. */
export declare function plain(s: string): string;
/** Escapes workflow-command data so text from a pull request cannot start another command. */
export declare function escapeCommandData(s: string): string;
/** Escapes workflow-command property values (such as `file` and `title`). */
export declare function escapeCommandProperty(s: string): string;
/** GitHub workflow commands for breaking changes, capped so a large diff stays within step annotation limits. */
export declare function toAnnotations(r: Report, limit?: number): string[];
/** A code span: nothing from the pull request can become a link, a mention, HTML or a new line. */
export declare function code(s: string, max?: number): string;
export declare function toText(r: Report): string;
export declare function toJson(r: Report): string;
export declare function toMarkdown(r: Report, limit?: number): string;
/** Is there anything a reviewer should look at? */
export declare function worthAComment(r: Report): boolean;
export declare function toComment(r: Report, coremodelsLink?: boolean): string;
