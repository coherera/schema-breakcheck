import type { Report } from './check.js';
export declare const MARKER = "<!-- schema-breakcheck -->";
export declare const COMMENT_LIMIT = 60000;
export declare const COREMODELS_LINE = "A merge keeps no record of who accepted a breaking change. [CoreModels](https://www.coremodels.io/?utm_source=schema-breakcheck&utm_medium=oss&utm_campaign=pr-comment) does: version history, review and approval.";
/** Safe in a terminal and in a CI log, where `##[...]` and `::...::` can be commands. */
export declare function plain(s: string): string;
/** A code span: nothing from the pull request can become a link, a mention, HTML or a new line. */
export declare function code(s: string, max?: number): string;
export declare function toText(r: Report): string;
export declare function toJson(r: Report): string;
export declare function toMarkdown(r: Report, limit?: number): string;
export declare function toComment(r: Report): string;
