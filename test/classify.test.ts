import { expect, it } from 'vitest';
import { docsOnly } from '../scripts/classify.mjs';

/** One entry of `git diff --raw -z`. */
const change = (path: string, old = '100644', now = '100644'): string => `:${old} ${now} 1111111 2222222 M\0${path}\0`;

it.each(['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'MAINTAINERS.md', 'SECURITY.md', '.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/idea.yml'])('%s is documentation', (path) => {
  expect(docsOnly(change(path))).toBe(true);
});

it.each([
  'src/dbt.ts', 'dist/cli.js', 'test/corpus/README.md', 'docs/RULES.md', 'docs/new.md', 'package.json', 'package-lock.json', 'action.yml', 'tsconfig.json',
  '.github/workflows/ci.yml', '.github/dependabot.yml', 'scripts/classify.mjs', 'scripts/package-files.txt', 'LICENSE', 'NOTICE', 'a-new-file', 'sub/README.md', 'README.md.js', 'readme.md',
])('%s is code', (path) => {
  expect(docsOnly(change(path))).toBe(false);
  expect(docsOnly(change('README.md') + change(path))).toBe(false);
});

it('a link or a program with the name of a document is code', () => {
  expect(docsOnly(change('README.md', '100644', '120000'))).toBe(false);
  expect(docsOnly(change('README.md', '100755', '100644'))).toBe(false);
  expect(docsOnly(change('CHANGELOG.md', '000000', '100644'))).toBe(true);
});

it('what cannot be read is code', () => {
  for (const raw of ['', 'README.md\0', ':100644 100644 1 2 M\0', change('README.md').slice(0, -1)]) expect(docsOnly(raw)).toBe(false);
});
