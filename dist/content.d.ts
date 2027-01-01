import { type Change } from './types.js';
/**
 * Content models: Strapi, WordPress Advanced Custom Fields (ACF) and Drupal configuration.
 *
 * Every type and field is read into two things. `raw` is everything the file says about it, and `facts` is what the rules
 * understand of that, each fact under the key it comes from. A rule that reports a difference claims its key. A key that
 * changed and that nobody claims is reported too, so no change of content goes by without an answer. So a value in a form
 * that the facts do not understand is never read as "no change".
 */
export type System = 'strapi' | 'acf' | 'drupal';
/** The system whose files are kept in such a place. */
export declare function contentPlace(path: string): System | undefined;
/** Is this revision of a file a content model, or a file in the place of one that cannot be read? */
export declare function isContent(path: string, text: string): boolean;
/** Is this a file in the place of a content model that cannot be read? */
export declare function unreadable(path: string, text: string): boolean;
export interface ContentOptions {
    /** The numbers of a text that cannot be held exactly. */
    numbers?: (text: string, path: string) => string[];
    /** Some file that may be a content model could not be followed, so a name cannot be proven new. */
    unfollowed?: boolean;
}
/**
 * `oldFiles` and `newFiles`: path to text, for the files whose place says that they may be content models.
 */
export declare function diffContent(oldFiles: Record<string, string>, newFiles: Record<string, string>, { numbers, unfollowed }?: ContentOptions): Change[];
