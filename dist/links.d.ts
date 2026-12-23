import { type Entry } from './git.js';
/** A file as it is seen at a path, with symbolic links followed. */
export interface Seen extends Entry {
    /** Where the content is, when a link led there. */
    real?: string;
    /** The link to a folder that this file was reached through, and the folder. */
    via?: {
        link: string;
        folder: string;
    };
}
/** The symbolic links of one revision, followed as long as they stay in the repository. */
export declare class Links {
    private tree;
    private content;
    private stops;
    private folded;
    constructor(tree: Map<string, Entry>, content: (e: Entry) => string);
    /** The path something really has, or the link or submodule where the way out of the repository begins. */
    walk(path: string): {
        path: string;
    } | {
        stop: Entry;
    } | undefined;
    /** The first link or submodule on the way to a path. */
    private first;
    file(path: string): Entry | undefined;
    /** Changes when a thing that cannot be read changes: a link out of the repository, a submodule, or a file whose name differs in case or in how an accent is written. */
    mark(path: string): string;
    /** All files, with links replaced by what they lead to. Links that cannot be followed stay links. */
    view(wanted: (path: string) => boolean): Map<string, Seen>;
}
