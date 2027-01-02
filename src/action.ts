import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exitCode, runCheck } from './check.js';
import { MARKER, toComment, toMarkdown, toText, worthAComment } from './format.js';
import { UserError } from './git.js';

const env = process.env;
const input = (name: string): string => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
const lines = (name: string): string[] | undefined => {
  const list = input(name).split('\n').map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
};

function flag(name: string, fallback: boolean): boolean {
  const v = input(name).toLowerCase();
  if (v === '') return fallback;
  if (v === 'true' || v === 'false') return v === 'true';
  throw new UserError(`Input ${name} must be true or false.`);
}

/** A workflow command. The data is escaped the way the runner expects, so it cannot start another one. */
function say(level: 'notice' | 'warning' | 'error', message: string): void {
  const data = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll('##[', '##\\[');
  process.stdout.write(`::${level}::${data}\n`);
}

interface Event {
  pull_request?: { number?: number; base?: { sha?: string } };
  repository?: { full_name?: string };
}

function readEvent(): Event {
  try {
    return JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? '', 'utf8')) as Event;
  } catch {
    return {};
  }
}

interface Comment {
  id: number;
  body?: string | null;
  user?: { type?: string; login?: string } | null;
}

/** Updates the comment of an earlier run. Without one, posts a new comment only when `create` is set. */
async function comment(event: Event, body: string, create: boolean): Promise<void> {
  const token = input('github-token');
  const repo = env.GITHUB_REPOSITORY || event.repository?.full_name;
  const number = event.pull_request?.number;
  if (!token || !repo || !number) throw new Error('there is no token, repository or pull request number');
  const api = (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const call = async (method: string, path: string, data?: unknown): Promise<unknown> => {
    const res = await fetch(`${api}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'schema-breakcheck',
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(20_000),
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method}`);
    return res.json();
  };

  const marked: Comment[] = [];
  for (let page = 1; ; page++) {
    const list = (await call('GET', `/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`)) as Comment[];
    marked.push(...list.filter((c) => c.body?.startsWith(MARKER)));
    if (list.length < 100) break;
  }
  // Anyone can post the marker. Only a comment by a bot, or by the owner of this token, is ours to edit.
  let mine = marked.find((c) => !c.user || c.user.type === 'Bot');
  if (!mine && marked.length > 0) {
    const me = (await call('GET', '/user').catch(() => undefined)) as { login?: string } | undefined;
    mine = marked.find((c) => me?.login !== undefined && c.user?.login === me.login);
  }
  if (mine) await call('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, { body });
  else if (create) await call('POST', `/repos/${repo}/issues/${number}/comments`, { body });
}

function output(values: Record<string, string | number>): void {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(''));
}

async function main(): Promise<number> {
  const event = readEvent();
  const strict = flag('strict', false);
  const wantComment = flag('comment', true);
  const coremodelsLink = flag('coremodels-link', true);
  const report = runCheck({
    cwd: resolve(env.GITHUB_WORKSPACE || '.', input('working-directory') || '.'),
    base: input('base') || event.pull_request?.base?.sha,
    schemas: lines('schemas'),
    dbt: lines('dbt'),
    definitions: input('definitions') || undefined,
  });
  process.stdout.write(toText(report));
  output({ result: report.result, breaking: report.counts.breaking ?? 0, warnings: report.counts.warning ?? 0, unknown: report.counts.unknown ?? 0 });
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, toMarkdown(report));
  if (wantComment && env.GITHUB_EVENT_NAME === 'pull_request') {
    try {
      await comment(event, toComment(report, coremodelsLink), worthAComment(report));
    } catch (e) {
      say('notice', `schema-breakcheck could not comment on the pull request (${e instanceof Error ? e.message : String(e)}). A pull request from a fork has a read-only token. The check result is not affected.`);
    }
  }
  const code = exitCode(report, strict);
  if (code !== 2) return code;
  const n = report.counts.unknown ?? 0;
  say(strict ? 'error' : 'warning', `schema-breakcheck could not judge ${n} change(s). Nothing is known to be breaking; look at the changes marked unknown.${strict ? ' This fails because strict is on.' : ''}`);
  return strict ? code : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    output({ result: 'error' });
    say('error', e instanceof UserError ? e.message : `Internal error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    process.exitCode = 3;
  },
);
