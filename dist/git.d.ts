/** A usage or git problem the user can fix. The CLI and the Action exit with 3. */
export declare class UserError extends Error {
}
export interface Entry {
    path: string;
    mode: string;
    oid: string;
    size: number;
}
export declare class Git {
    readonly top: string;
    /** The working directory inside the repository: '' or 'sub/folder/'. */
    readonly prefix: string;
    private env;
    private temp;
    constructor(cwd: string);
    run(args: string[], input?: string): Buffer;
    private tryRun;
    private depthHint;
    commit(ref: string, what: string): string;
    defaultBase(): string;
    mergeBase(a: string, b: string): string;
    /** The working tree as a git tree, built in a temporary index and object folder. The repository is not touched. */
    workingTree(wanted: (path: string) => boolean): string;
    treeId(treeish: string): string;
    tree(treeish: string): Map<string, Entry>;
    /** Old path to new path, from git's own rename detection. */
    renames(from: string, to: string, pathspecs: string[]): Map<string, string>;
    /** Contents by object id, read in batches. */
    blobs(entries: Entry[]): Map<string, Buffer>;
    close(): void;
}
