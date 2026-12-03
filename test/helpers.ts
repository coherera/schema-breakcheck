import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const CLI = join(ROOT, 'dist/cli.js');
export const ACTION = join(ROOT, 'dist/action.js');

export class Repo {
  readonly dir = realpathSync(mkdtempSync(join(tmpdir(), 'sbc-test-')));
  constructor() {
    this.git('init', '-q', '-b', 'main');
    this.git('config', 'user.email', 'test@example.com');
    this.git('config', 'user.name', 'test');
    this.git('config', 'commit.gpgsign', 'false');
  }
  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  write(path: string, content: unknown): this {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true });
    writeFileSync(join(this.dir, path), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    return this;
  }
  commit(message = 'c'): string {
    this.git('add', '-A');
    this.git('commit', '-q', '--allow-empty', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }
}

export interface Result {
  code: number | null;
  out: string;
  err: string;
}

export function run(script: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<Result> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let [out, err] = ['', ''];
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', fail);
    child.on('close', (code) => done({ code, out, err }));
  });
}

export const cli = (cwd: string, ...args: string[]): Promise<Result> => run(CLI, args, cwd);

export interface Json {
  result: string;
  checked: number;
  found: number;
  skipped: { file: string; reason: string }[];
  changes: { rule: string; file: string; pointer: string; message: string }[];
}

export async function check(cwd: string, ...args: string[]): Promise<Json & { code: number | null; rules: string[] }> {
  const r = await cli(cwd, 'check', '--format', 'json', ...args);
  if (r.code === 3) throw new Error(r.err);
  const j = JSON.parse(r.out) as Json;
  return { ...j, code: r.code, rules: j.changes.map((c) => `${c.rule} ${c.file}`).sort() };
}
