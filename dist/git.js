import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
/** A usage or git problem the user can fix. The CLI and the Action exit with 3. */
export class UserError extends Error {
}
const DEPTH = 'This is a shallow clone. Fetch the full history: set fetch-depth: 0 on actions/checkout, or run git fetch --unshallow.';
const PARTIAL = 'This is a partial clone, and the objects it left out are needed. Clone without --filter.';
export class Git {
    top;
    /** The working directory inside the repository: '' or 'sub/folder/'. */
    prefix;
    env;
    temp;
    constructor(cwd) {
        this.env = {
            ...process.env,
            // Reading a revision must never fetch from a remote, also not in a partial clone.
            GIT_NO_LAZY_FETCH: '1',
            GIT_ALLOW_PROTOCOL: 'none',
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            LC_ALL: 'C',
        };
        this.top = cwd;
        this.prefix = this.run(['rev-parse', '--show-prefix']).toString('utf8').replace(/\n$/, '');
        this.top = this.run(['rev-parse', '--show-toplevel']).toString('utf8').replace(/\n$/, '');
    }
    run(args, input = '') {
        try {
            return execFileSync('git', args, { cwd: this.top, env: this.env, input, maxBuffer: 2 ** 30, stdio: ['pipe', 'pipe', 'pipe'] });
        }
        catch (e) {
            const err = e;
            if (err.code === 'ENOENT')
                throw new UserError(existsSync(this.top) ? 'git was not found on the PATH.' : `No such folder: ${this.top}`);
            const said = err.stderr?.toString('utf8').trim().split('\n').slice(0, 3).join(' ');
            throw new UserError(`git ${args[0] ?? ''} failed: ${said || err.message}${this.partial() ? ` ${PARTIAL}` : ''}`);
        }
    }
    /** Was this repository cloned with --filter? Git would then fetch a missing object, which this tool does not let it do. */
    partial() {
        try {
            const keys = execFileSync('git', ['config', '--name-only', '--get-regexp', '^(extensions\\.partialclone|remote\\..*\\.(promisor|partialclonefilter))$'], { cwd: this.top, env: this.env, stdio: ['ignore', 'pipe', 'ignore'] });
            return keys.length > 0;
        }
        catch {
            return false;
        }
    }
    tryRun(args) {
        try {
            return this.run(args).toString('utf8').trim();
        }
        catch (e) {
            if (e instanceof UserError)
                return undefined;
            throw e;
        }
    }
    depthHint() {
        return this.tryRun(['rev-parse', '--is-shallow-repository']) === 'true' ? ` ${DEPTH}` : '';
    }
    commit(ref, what) {
        if (ref.startsWith('-'))
            throw new UserError(`The ${what} ref ${JSON.stringify(ref)} is refused: a ref cannot begin with "-".`);
        const sha = ref === '' ? undefined : this.tryRun(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
        if (!sha)
            throw new UserError(`The ${what} commit ${JSON.stringify(ref)} was not found.${this.depthHint()}`);
        return sha;
    }
    defaultBase() {
        for (const ref of ['origin/HEAD', 'origin/main', 'origin/master']) {
            if (this.tryRun(['rev-parse', '--verify', '--quiet', `refs/remotes/${ref}^{commit}`]))
                return `refs/remotes/${ref}`;
        }
        throw new UserError(`No base to compare with: origin/HEAD, origin/main and origin/master do not exist here. Pass --base <git ref>.${this.depthHint()}`);
    }
    mergeBase(a, b) {
        const sha = this.tryRun(['merge-base', a, b])?.split('\n')[0];
        if (!sha)
            throw new UserError(`The base and the head have no common commit.${this.depthHint()}`);
        return sha;
    }
    /** The working tree as a git tree, built in a temporary index and object folder. The repository is not touched. */
    workingTree(wanted) {
        const gitPath = (name) => resolve(this.top, this.run(['rev-parse', '--git-path', name]).toString('utf8').replace(/\n$/, ''));
        const index = gitPath('index');
        const objects = gitPath('objects');
        this.temp = mkdtempSync(join(tmpdir(), 'schema-breakcheck-'));
        const tempIndex = join(this.temp, 'index');
        if (existsSync(index)) {
            copyFileSync(index, tempIndex);
            // Git re-reads files that are not older than the index. A copy with a newer time would hide an edit made
            // right after the last git command, so the copy keeps the old time, rounded down.
            const seconds = Math.floor(statSync(index).mtimeMs / 1000);
            utimesSync(tempIndex, seconds, seconds);
        }
        mkdirSync(join(this.temp, 'objects'));
        const more = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
        this.env = {
            ...this.env,
            GIT_INDEX_FILE: tempIndex,
            GIT_OBJECT_DIRECTORY: join(this.temp, 'objects'),
            GIT_ALTERNATE_OBJECT_DIRECTORIES: more ? `${objects}${delimiter}${more}` : objects,
        };
        const names = (...which) => this.run(['ls-files', '-z', ...which]).toString('utf8').split('\0').filter((p) => p !== '' && !p.endsWith('/'));
        // Any tracked file can be what a $ref or a link leads to.
        const list = [...new Set([...names('--modified', '--deleted'), ...names('--others', '--exclude-standard').filter(wanted)])];
        if (list.length > 0)
            this.run(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], list.map((p) => `${p}\0`).join(''));
        return this.run(['write-tree', '--missing-ok']).toString('utf8').trim();
    }
    treeId(treeish) {
        return this.run(['rev-parse', '--verify', `${treeish}^{tree}`]).toString('utf8').trim();
    }
    /** Files, symbolic links (mode 120000) and submodules (mode 160000). Sizes are asked for later: git would need every blob for them. */
    tree(treeish) {
        const out = new Map();
        for (const line of this.run(['ls-tree', '-r', '-z', '--full-tree', treeish]).toString('utf8').split('\0')) {
            if (line === '')
                continue;
            const m = /^(\d+) (?:blob|commit) ([0-9a-f]+)\t(.*)$/s.exec(line);
            // A line that is passed over would be a file that is silently not checked.
            if (!m)
                throw new UserError(`git ls-tree printed something unexpected: ${JSON.stringify(line)}`);
            out.set(m[3], { path: m[3], mode: m[1], oid: m[2] });
        }
        return out;
    }
    known = new Map();
    /** Sizes by object id. Stops when an object is not there, whatever the version of git does about it. */
    sizes(entries) {
        const todo = [...new Map(entries.filter((e) => !this.known.has(e.oid)).map((e) => [e.oid, e])).values()];
        if (todo.length > 0) {
            const lines = this.run(['cat-file', '--batch-check'], todo.map((e) => `${e.oid}\n`).join('')).toString('utf8').split('\n');
            todo.forEach((e, i) => {
                const m = /^[0-9a-f]+ blob (\d+)$/.exec(lines[i] ?? '');
                if (!m)
                    throw new UserError(`git has no content for ${JSON.stringify(e.path)} (${e.oid}). ${this.partial() ? PARTIAL : 'The repository is not complete, for example because it was a partial clone.'}`);
                this.known.set(e.oid, Number(m[1]));
            });
        }
        return this.known;
    }
    /** Old path to new path, from git's own rename detection. */
    renames(from, to, pathspecs) {
        const parts = this.run(['diff-tree', '-r', '-z', '-M', '-l0', '--name-status', '--no-ext-diff', from, to, '--', ...pathspecs]).toString('utf8').split('\0');
        const out = new Map();
        for (let i = 0; i + 1 < parts.length;) {
            const status = parts[i];
            if (/^[RC]/.test(status)) {
                if (status.startsWith('R'))
                    out.set(parts[i + 1], parts[i + 2]);
                i += 3;
            }
            else
                i += 2;
        }
        return out;
    }
    /** Contents by object id, read in batches. */
    blobs(entries) {
        const out = new Map();
        const todo = [...new Map(entries.map((e) => [e.oid, e])).values()];
        const sizes = this.sizes(todo);
        for (let next = 0; next < todo.length;) {
            const batch = [];
            for (let bytes = 0; next < todo.length; next++) {
                const e = todo[next];
                const size = sizes.get(e.oid);
                if (batch.length > 0 && bytes + size > 2 ** 26)
                    break;
                bytes += size;
                batch.push(e);
            }
            const buf = this.run(['cat-file', '--batch'], batch.map((e) => `${e.oid}\n`).join(''));
            let at = 0;
            for (const e of batch) {
                const eol = buf.indexOf(10, at);
                const m = /^[0-9a-f]+ blob (\d+)$/.exec(buf.toString('utf8', at, eol));
                if (!m)
                    throw new UserError(`git has no content for ${JSON.stringify(e.path)}. ${PARTIAL}`);
                const start = eol + 1;
                out.set(e.oid, buf.subarray(start, start + Number(m[1])));
                at = start + Number(m[1]) + 1;
            }
        }
        return out;
    }
    close() {
        if (this.temp)
            rmSync(this.temp, { recursive: true, force: true });
        this.temp = undefined;
    }
}
