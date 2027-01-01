// Says whether a change is documentation only. CI then skips the jobs that cannot find anything in it.
// usage: git diff --raw -z --no-renames BASE HEAD | node scripts/classify.mjs      prints true or false
// What is not on the list below is code. docs/RULES.md is not on it: the tests read that file.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DOCS = /^(README|CHANGELOG|CONTRIBUTING|MAINTAINERS|SECURITY|CODE_OF_CONDUCT)\.md$|^\.github\/(PULL_REQUEST_TEMPLATE\.md|ISSUE_TEMPLATE\/[^/]+)$/;
// A plain file, or no file. A link or a program under one of these names is code.
const PLAIN = ['100644', '000000'];

export function docsOnly(raw) {
  const parts = raw.split('\0');
  if (parts.pop() !== '' || parts.length === 0 || parts.length % 2 !== 0) return false;
  for (let i = 0; i < parts.length; i += 2) {
    const [old, now] = parts[i].slice(1).split(' ');
    if (!PLAIN.includes(old) || !PLAIN.includes(now) || !DOCS.test(parts[i + 1])) return false;
  }
  return true;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(docsOnly(readFileSync(0, 'utf8')));
