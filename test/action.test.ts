import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { ANNOTATION_LIMIT, COMMENT_LIMIT, COREMODELS_LINE, MARKER, toAnnotations } from '../src/format.js';
import { ACTION, Repo, run, type Result } from './helpers.js';

interface Posted {
  id: number;
  body: string;
  user: { type: string; login: string };
}

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function github(status = 200, comments: Posted[] = []): Promise<{ url: string; comments: Posted[]; calls: string[] }> {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (d: Buffer) => (data += d.toString()));
    req.on('end', () => {
      calls.push(`${req.method} ${req.url}`);
      const send = (code: number, value: unknown): void => void res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value));
      const url = new URL(req.url ?? '', 'http://x');
      if (status !== 200 && req.method !== 'GET') return send(status, { message: 'Resource not accessible by integration' });
      if (req.headers.authorization !== 'Bearer t0ken') return send(401, {});
      const body = data ? (JSON.parse(data) as { body: string }).body : '';
      if (req.method === 'GET' && url.pathname === '/repos/o/r/issues/7/comments') {
        const page = Number(url.searchParams.get('page'));
        return send(200, comments.slice((page - 1) * 100, page * 100));
      }
      if (req.method === 'POST' && url.pathname === '/repos/o/r/issues/7/comments') {
        comments.push({ id: 1000 + comments.length, body, user: { type: 'Bot', login: 'github-actions[bot]' } });
        return send(201, {});
      }
      const found = comments.find((c) => req.method === 'PATCH' && url.pathname === `/repos/o/r/issues/comments/${c.id}`);
      if (!found) return send(404, {});
      found.body = body;
      send(200, {});
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, comments, calls };
}

async function act(r: Repo, base: string, url: string, more: NodeJS.ProcessEnv = {}): Promise<Result & { outputs: string; summary: string }> {
  const out = new Repo().dir;
  for (const f of ['output', 'summary']) writeFileSync(join(out, f), '');
  writeFileSync(join(out, 'event'), JSON.stringify({ pull_request: { number: 7, base: { sha: base } } }));
  const got = await run(ACTION, [], r.dir, {
    GITHUB_WORKSPACE: r.dir,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: join(out, 'event'),
    GITHUB_REPOSITORY: 'o/r',
    GITHUB_API_URL: url,
    GITHUB_OUTPUT: join(out, 'output'),
    GITHUB_STEP_SUMMARY: join(out, 'summary'),
    'INPUT_GITHUB-TOKEN': 't0ken',
    ...more,
  });
  return { ...got, outputs: readFileSync(join(out, 'output'), 'utf8'), summary: readFileSync(join(out, 'summary'), 'utf8') };
}

const props = (...names: string[]): object => ({ properties: Object.fromEntries(names.map((n) => [n, {}])) });

it('two runs leave one comment, and the last line depends on the result', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  r.write('a.schema.json', props()).commit();
  const others: Posted[] = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, body: i === 0 ? `${MARKER}\nnot ours` : 'hi', user: { type: 'User', login: 'someone' } }));
  const gh = await github(200, others);
  const first = await act(r, base, gh.url);
  expect(first.code).toBe(1);
  expect(first.outputs).toBe('result=breaking\nbreaking=1\nwarnings=0\nunknown=0\n');
  expect(first.summary).toContain('JS001');
  expect(first.summary).not.toContain('CoreModels');
  expect(gh.comments).toHaveLength(101);
  expect(gh.comments[100]?.body.startsWith(MARKER)).toBe(true);
  expect(gh.comments[100]?.body.trimEnd().endsWith(COREMODELS_LINE)).toBe(true);

  r.write('a.schema.json', props('x', 'y')).commit();
  const second = await act(r, base, gh.url);
  expect([second.code, second.outputs]).toEqual([0, 'result=safe\nbreaking=0\nwarnings=0\nunknown=0\n']);
  expect(gh.comments).toHaveLength(101);
  expect(gh.comments[100]?.body).toContain('The changes reported here earlier are gone.');
  expect(gh.comments[100]?.body).toContain('JS002');
  expect(gh.comments[100]?.body).not.toContain('CoreModels');
  expect(gh.comments[100]?.body.trimEnd().endsWith('checked 1 of 1 files')).toBe(true);
  expect(gh.comments[0]?.body).toBe(`${MARKER}\nnot ours`);
});

it('posts nothing when every change is safe, nothing changed or nothing was found', async () => {
  const gh = await github();
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  expect((await act(r, base, gh.url)).summary).toContain('checked 1 of 1 files');
  r.write('a.schema.json', props('x', 'y')).commit();
  expect((await act(r, base, gh.url)).summary).toContain('JS002');
  const empty = new Repo();
  expect((await act(empty, empty.write('a.txt', 'a').commit(), gh.url)).summary).toContain('Nothing was checked.');
  expect(gh.comments).toEqual([]);
  // A warning is worth a comment.
  r.write('a.schema.json', { ...props('x'), title: 'a', format: 'b' }).commit();
  await act(r, base, gh.url);
  expect(gh.comments).toHaveLength(1);
});

it('coremodels-link: false leaves the line out', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  r.write('a.schema.json', props()).commit();
  const gh = await github();
  await act(r, base, gh.url, { 'INPUT_COREMODELS-LINK': 'false' });
  expect(gh.comments[0]?.body).toContain('JS001');
  expect(gh.comments[0]?.body).not.toContain('CoreModels');
  await act(r, base, gh.url);
  expect(gh.comments[0]?.body.trimEnd().endsWith('(Both are made by the company behind this tool.)')).toBe(true);
  expect(gh.comments[0]?.body).toContain('](https://www.schematica.io/app/json-schema-visualizer?utm_source=schema-breakcheck&utm_medium=oss&utm_campaign=pr-comment)');
});

it('a refused comment leaves the result unchanged', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  r.write('a.schema.json', props()).commit();
  const gh = await github(403);
  const got = await act(r, base, gh.url);
  expect(got.code).toBe(1);
  expect(got.out).toMatch(/^::notice::.*403/m);
  expect(got.out).toMatch(/^::error file=a\.schema\.json,title=schema-breakcheck JS001::JS001 \/properties\/x: Property "x" was removed\.$/m);
  expect(got.outputs).toContain('result=breaking');
  const offline = await act(r, base, 'http://127.0.0.1:1');
  expect([offline.code, offline.outputs]).toEqual([1, got.outputs]);
});

it('unknown passes with a warning, and fails with strict', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', { not: {} }).commit();
  r.write('a.schema.json', { not: { type: 'null' } }).commit();
  const gh = await github();
  const got = await act(r, base, gh.url);
  expect([got.code, got.outputs]).toEqual([0, 'result=unknown\nbreaking=0\nwarnings=0\nunknown=1\n']);
  expect(got.out).toMatch(/^::warning::.*could not judge 1 change/m);
  expect(gh.comments[0]?.body).toContain('could not be judged');
  expect(gh.comments[0]?.body).toContain('JS900');
  const strict = await act(r, base, gh.url, { INPUT_STRICT: 'true' });
  expect(strict.code).toBe(2);
  expect(strict.out).toMatch(/^::error::.*strict/m);
  // Breaking still fails, without the warning about unknown.
  r.write('a.schema.json', { not: { type: 'null' }, type: 'null' }).commit();
  const both = await act(r, base, gh.url);
  expect(both.code).toBe(1);
  expect(both.out).not.toMatch(/^::/m);
});

it('comment: false and other events make no call', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  const gh = await github();
  await act(r, base, gh.url, { INPUT_COMMENT: 'false' });
  await act(r, base, gh.url, { GITHUB_EVENT_NAME: 'push' });
  expect(gh.calls).toEqual([]);
});

it('hostile text stays inside code spans, and cannot start a workflow command', async () => {
  const r = new Repo();
  const nasty = ['@octocat', '``` ` ``', '<img src=x onerror=1>', '[x](https://evil.test)', '\n\n# big\n::error::boom', '##[error]boom', '-->', '\u202eabc', '\\`|\\', '`', 'https://evil.test #1'];
  const base = r.write('@team `x` <b>.schema.json', props(...nasty)).commit();
  r.write('@team `x` <b>.schema.json', props()).commit();
  const gh = await github();
  const got = await act(r, base, gh.url);
  expect(got.code).toBe(1);
  expect(got.out).not.toMatch(/^\s*::/m);
  expect(got.out).not.toContain('##[');
  const body = gh.comments[0]?.body ?? '';
  // Take the code spans out the way CommonMark finds them: a run of backticks up to the next run of the same length.
  const rest = body.replace(/(?<!`)(`+)(?!`)(.*?)(?<!`)\1(?!`)/g, '');
  expect(rest).not.toMatch(/`|@|<img|<b>|evil|big|boom|octocat|\u202e/);
  expect(body.match(/JS001/g)).toHaveLength(nasty.length);
});

it('caps the comment and the job summary, and says what was cut', async () => {
  const r = new Repo();
  const counts = [4600, 4600, 4532];
  const total = 13_732;
  counts.forEach((n, f) => r.write(`f${f}.schema.json`, props(...Array.from({ length: n }, (_, i) => `\u6f22\u5b57_${i}`))));
  const base = r.commit();
  counts.forEach((_, f) => r.write(`f${f}.schema.json`, props()));
  r.commit();
  const gh = await github();
  const { summary } = await act(r, base, gh.url);
  const body = gh.comments[0]?.body ?? '';
  // GitHub refuses a comment over 65,536 characters and a job summary over 1 MiB.
  expect(body.length).toBeLessThanOrEqual(COMMENT_LIMIT);
  expect(body.length).toBeGreaterThan(COMMENT_LIMIT - 2000);
  expect(COMMENT_LIMIT).toBeLessThan(65_536);
  expect(Buffer.byteLength(summary)).toBeLessThan(2 ** 20);
  for (const text of [body, summary]) {
    const listed = text.match(/JS001/g)?.length ?? 0;
    expect(listed).toBeGreaterThan(100);
    expect(text).toContain(`and ${total - listed} more (${total} changes in all)`);
    expect(text).toContain(`Breaking changes found: ${total} breaking, 0 unknown, 0 warning, 0 safe.`);
    expect(text).toContain('checked 3 of 3 files');
  }
  expect(body.trimEnd().endsWith(COREMODELS_LINE)).toBe(true);
});

it('a shallow clone exits 3 and names fetch-depth: 0', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props('x')).commit();
  r.write('a.schema.json', props()).commit();
  const to = new Repo();
  execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(r.dir).href, join(to.dir, 'c')], { stdio: 'ignore' });
  const got = await act(to, base, 'http://127.0.0.1:1', { 'INPUT_WORKING-DIRECTORY': 'c' });
  expect(got.code).toBe(3);
  expect(got.out).toMatch(/^::error::.*fetch-depth: 0/m);
  expect(got.outputs).toBe('result=error\n');
});

it('caps file annotations when the comment is refused and escapes hostile file names and values', async () => {
  const r = new Repo();
  const base = r.write('a.schema.json', props(...Array.from({ length: ANNOTATION_LIMIT + 3 }, (_, i) => `p${i}`))).commit();
  r.write('a.schema.json', props()).commit();
  const gh = await github(403);
  const got = await act(r, base, gh.url);
  expect(got.code).toBe(1);
  const errors = got.out.split('\n').filter((l) => l.startsWith('::error file=a.schema.json,'));
  expect(errors).toHaveLength(ANNOTATION_LIMIT);
  expect(got.out).toContain(`schema-breakcheck found ${ANNOTATION_LIMIT + 3} breaking changes; showing the first ${ANNOTATION_LIMIT} as file annotations.`);

  const hostile = toAnnotations({
    result: 'breaking',
    class: 'breaking',
    counts: { breaking: 1, unknown: 0, warning: 0, safe: 0 },
    checked: 1,
    found: 1,
    skipped: [],
    notes: [],
    changes: [
      {
        rule: 'JS001',
        class: 'breaking',
        file: 'dir/a\n::error::pwned,col=1.schema.json',
        pointer: '/properties/x%20::y',
        message: 'Property "x\r\n::error::boom\n##[error]bad" was removed.',
      },
      {
        rule: 'JS013',
        class: 'warning',
        file: 'ignored.schema.json',
        pointer: '/format',
        message: 'format changed',
      },
    ],
  });
  expect(hostile).toHaveLength(1);
  expect(hostile[0]).toBe(
    '::error file=dir/a%0A%3A%3Aerror%3A%3Apwned%2Ccol=1.schema.json,title=schema-breakcheck JS001::JS001 /properties/x%2520:\\:y: Property "x\\u000d\\u000a:\\:error:\\:boom\\u000a##\\[error]bad" was removed.',
  );
  expect(hostile[0]).not.toMatch(/[\r\n]/);
  expect(hostile[0]).not.toContain('##[');
});
