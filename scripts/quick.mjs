// The check to run before a push: build, typecheck and the tests near what you changed. It is a first look, not the suite:
// CI runs every test. The slow random sweeps are left out, unless you changed their test file.
// usage: npm run quick [-- <git ref to compare with, origin/main by default>]
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean);
const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
const vitest = (...args) => run('node_modules/vitest/vitest.mjs', 'run', ...args);

const [base] = git('merge-base', process.argv[2] ?? 'origin/main', 'HEAD');
const touched = [...git('diff', '--name-only', base), ...git('ls-files', '--others', '--exclude-standard')];
const changed = touched.filter((f) => /^test\/[^/]+\.test\.ts$/.test(f) && existsSync(f));
const near = ['rules', 'corpus', 'json-schema', 'places', 'urls', 'first-release', 'classify', ...touched.flatMap((f) => /^src\/([^/]+)\.ts$/.exec(f)?.[1] ?? [])];
const files = [...new Set(near.map((n) => `test/${n}.test.ts`))].filter((f) => existsSync(f) && !changed.includes(f));

run('scripts/build.mjs');
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', 'tsconfig.test.json');
try {
  vitest(...files, '--testNamePattern', '^(?!.*(random|key by key|ajv rejects))');
  if (changed.length > 0) vitest(...changed);
} catch {
  process.exit(1);
}
