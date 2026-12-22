// Fails when the files in the npm package differ from scripts/package-files.txt, in either direction.
// usage: node scripts/check-pack.mjs [package.tgz]   Without a tarball, asks npm what it would pack.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

function packed(tarball) {
  if (tarball) return lines(run('tar', ['-tzf', tarball])).filter((p) => !p.endsWith('/')).map((p) => p.replace(/^package\//, ''));
  const out = JSON.parse(run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts']));
  // npm 11 prints a list, npm 12 an object keyed by package name.
  const [pack] = Object.values(out);
  return pack.files.map((f) => f.path);
}

const wanted = lines(readFileSync(new URL('package-files.txt', import.meta.url), 'utf8'));
const got = packed(process.argv[2]);
const extra = got.filter((p) => !wanted.includes(p));
const missing = wanted.filter((p) => !got.includes(p));
for (const p of extra) console.error(`not on the list: ${p}`);
for (const p of missing) console.error(`missing: ${p}`);
console.log(`package files: ${got.length} packed, ${wanted.length} listed, ${extra.length} extra, ${missing.length} missing`);
if (wanted.length === 0 || extra.length + missing.length > 0) process.exit(1);
