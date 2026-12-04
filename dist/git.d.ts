/** A usage or git problem the user can fix. The CLI and the Action exit with 3. */
export declare class UserError extends Error {
}
export interface Entry {
    path: string;
    mode: string;
    oid: string;
}
export declare class Git {
    readonly top: string;
    /** The working directory inside the repository: '' or 'sub/folder/'. */
    readonly prefix: string;
    private env;
    private temp;
    constructor(cwd: string);
    run(args: string[], input?: string): Buffer;
    /** Was this repository cloned with --filter? Git would then fetch a missing object, which this tool does not let it do. */
    private partial;
    private tryRun;
    private depthHint;
    commit(ref: string, what: string): string;
    defaultBase(): string;
    mergeBase(a: string, b: string): string;
    /** The working tree as a git tree, built in a temporary index and object folder. The repository is not touched. */
    workingTree(wanted: (path: string) => boolean): string;
    treeId(treeish: string): string;
    /** Files, symbolic links (mode 120000) and submodules (mode 160000). Sizes are asked for later: git would need every blob for them. */
    tree(treeish: string): Map<string, Entry>;
    private known;
    /** Sizes by object id. Stops when an object is not there, whatever the version of git does about it. */
    sizes(entries: Entry[]): Map<string, number>;
    /** Old path to new path, from git's own rename detection. */
    renames(from: string, to: string, pathspecs: string[]): Map<string, string>;
    /** Contents by object id, read in batches. */
    blobs(entries: Entry[]): Map<string, Buffer>;
    close(): void;
}
