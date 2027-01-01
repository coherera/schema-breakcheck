#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { exitCode, runCheck, runDiff } from './check.js';
import { plain, toJson, toMarkdown, toText } from './format.js';
import { UserError } from './git.js';
const USAGE = `Report breaking changes in JSON Schema files (JSON or YAML), dbt property YAML and content models.

Usage:
  schema-breakcheck check [--base <git ref>] [--head <git ref>] [options]
  schema-breakcheck diff <old> <new> [options]          (two JSON Schema files, .json or .yaml)

Options:
  --base <ref>       compare with the merge base of this ref
                     (default: origin/HEAD, then origin/main, then origin/master)
  --head <ref>       the new revision (default: the working tree)
  --schemas <glob>   JSON Schema files, instead of the default ones; repeatable
  --dbt <glob>       dbt property files, instead of the default ones; repeatable
  --ignore-keyword <name>
                     treat this non-standard keyword like an annotation (JS017); repeatable
  --strict           exit 1 on warnings too
  --format <format>  text, json or markdown (default: text)
  --help, --version

The check command also reads Strapi, WordPress ACF and Drupal content models.

Globs are relative to the current folder and know **, *, ? and {a,b}. Quote them.
Only files under the current folder are checked.

Exit codes: 0 nothing breaking, 1 breaking, 2 unknown and nothing breaking, 3 usage or git error.
`;
const FORMATS = new Map([
    ['text', toText],
    ['json', toJson],
    ['markdown', (r) => toMarkdown(r, Infinity)],
]);
function parse(args) {
    try {
        return parseArgs({
            args,
            allowPositionals: true,
            options: {
                base: { type: 'string' },
                head: { type: 'string' },
                schemas: { type: 'string', multiple: true },
                dbt: { type: 'string', multiple: true },
                'ignore-keyword': { type: 'string', multiple: true },
                strict: { type: 'boolean', default: false },
                format: { type: 'string', default: 'text' },
                help: { type: 'boolean', short: 'h' },
                version: { type: 'boolean' },
            },
        });
    }
    catch (e) {
        throw new UserError(`${e instanceof Error ? e.message : String(e)}\nRun schema-breakcheck --help.`);
    }
}
function main(argv) {
    const { values: v, positionals } = parse(argv);
    if (v.help) {
        process.stdout.write(USAGE);
        return 0;
    }
    if (v.version) {
        const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
        process.stdout.write(`${pkg.version}\n`);
        return 0;
    }
    const format = FORMATS.get(v.format);
    if (!format)
        throw new UserError(`Unknown --format ${JSON.stringify(v.format)}. Use text, json or markdown.`);
    const [command, ...rest] = positionals;
    let report;
    if (command === 'check') {
        if (rest.length > 0)
            throw new UserError(`Unexpected argument ${JSON.stringify(rest[0])}. Quote globs so the shell does not expand them.`);
        report = runCheck({ cwd: process.cwd(), base: v.base, head: v.head, schemas: v.schemas, dbt: v.dbt, ignoreKeywords: v['ignore-keyword'] });
    }
    else if (command === 'diff') {
        if (v.base !== undefined || v.head !== undefined || v.schemas || v.dbt)
            throw new UserError('--base, --head, --schemas and --dbt belong to the check command.');
        const [a, b] = rest;
        if (a === undefined || b === undefined || rest.length > 2)
            throw new UserError('diff needs exactly two files: schema-breakcheck diff <old.json> <new.json>');
        report = runDiff(a, b, process.cwd(), v['ignore-keyword']);
    }
    else
        throw new UserError(command === undefined ? USAGE : `Unknown command ${JSON.stringify(command)}.\nRun schema-breakcheck --help.`);
    process.stdout.write(format(report));
    return exitCode(report, v.strict);
}
try {
    process.exitCode = main(process.argv.slice(2));
}
catch (e) {
    const message = e instanceof UserError ? e.message : `Internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`;
    process.stderr.write(`${message.split('\n').map(plain).join('\n')}\n`);
    process.exitCode = 3;
}
