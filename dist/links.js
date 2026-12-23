import { posix } from 'node:path';
import { UserError } from './git.js';
import { inSkippedDir } from './util.js';
const MOST = 100_000;
/** File systems do not agree on whether names that differ only in this are the same. */
const fold = (path) => path.normalize('NFC').toLowerCase();
/** The symbolic links of one revision, followed as long as they stay in the repository. */
export class Links {
    tree;
    content;
    stops = new Map();
    folded;
    constructor(tree, content) {
        this.tree = tree;
        this.content = content;
        for (const e of tree.values())
            if (!e.mode.startsWith('100'))
                this.stops.set(e.path, e);
    }
    /** The path something really has, or the link or submodule where the way out of the repository begins. */
    walk(path) {
        let p = path;
        for (let hops = 0; hops < 40; hops++) {
            const through = this.first(p);
            if (!through)
                return { path: p };
            const to = through.mode === '120000' ? this.content(through) : '/';
            const next = posix.normalize(posix.join(posix.dirname(through.path), to, p.slice(through.path.length))).replace(/\/$/, '');
            if (to.startsWith('/') || next === '..' || next.startsWith('../'))
                return { stop: through };
            p = next;
        }
        return undefined;
    }
    /** The first link or submodule on the way to a path. */
    first(p) {
        if (this.stops.size === 0)
            return undefined;
        for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
            const e = this.stops.get(p.slice(0, i));
            if (e)
                return e;
        }
        return this.stops.get(p);
    }
    file(path) {
        const to = this.walk(path);
        return to && 'path' in to ? this.tree.get(to.path) : undefined;
    }
    /** Changes when a thing that cannot be read changes: a link out of the repository, a submodule, or a file whose name differs in case or in how an accent is written. */
    mark(path) {
        const to = this.walk(path);
        if (to && 'stop' in to)
            return `${to.stop.path} ${to.stop.oid}`;
        const there = to && this.tree.get(to.path);
        if (there)
            return there.oid;
        if (!this.folded) {
            this.folded = new Map();
            for (const p of this.view(() => true).keys())
                this.folded.set(fold(p), [...(this.folded.get(fold(p)) ?? []), p]);
        }
        const alike = [path, ...(to ? [to.path] : [])].flatMap((p) => this.folded?.get(fold(p)) ?? []);
        return [...new Set(alike)].map((p) => this.file(p)?.oid ?? '').sort().join(' ');
    }
    /** All files, with links replaced by what they lead to. Links that cannot be followed stay links. */
    view(wanted) {
        const out = new Map(this.tree);
        const under = new Map();
        let added = 0;
        const follow = (link, via, above) => {
            const to = this.walk(link);
            if (!to || 'stop' in to)
                return;
            const file = this.tree.get(to.path);
            if (file) {
                if (wanted(link))
                    out.set(link, { ...file, path: link, real: to.path, ...(via ? { via } : {}) });
                return;
            }
            const folder = to.path;
            // A folder that holds the link, or one that led here, would go round in circles. Its files are seen where they are.
            if (folder === '.' || [link, ...above].some((p) => p === folder || p.startsWith(`${folder}/`)))
                return;
            let files = under.get(folder);
            if (!files) {
                files = [...this.tree.values()].filter((e) => e.path.startsWith(`${folder}/`));
                under.set(folder, files);
            }
            if (files.length > 0)
                out.delete(link);
            for (const e of files) {
                if (++added > MOST)
                    throw new UserError(`Symbolic links lead to more than ${MOST} files.`);
                const path = link + e.path.slice(folder.length);
                const here = { link: via?.link ?? link, folder: via?.folder ?? folder };
                if (e.mode === '120000') {
                    if (wanted(path))
                        out.set(path, { ...e, path, via: here });
                    follow(path, here, [...above, link, folder]);
                }
                else if (e.mode !== '160000' && wanted(path))
                    out.set(path, { ...e, path, real: e.path, via: here });
            }
        };
        for (const e of this.stops.values())
            if (e.mode === '120000' && !inSkippedDir(e.path))
                follow(e.path, undefined, []);
        return out;
    }
}
