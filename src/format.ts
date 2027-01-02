import type { Report } from './check.js';
import { CLASS_ORDER, type Change } from './types.js';
import { clip } from './util.js';

export const MARKER = '<!-- schema-breakcheck -->';
export const COMMENT_LIMIT = 60_000;
export const ANNOTATION_LIMIT = 10;
export const COREMODELS_LINE =
  "Meant to make this change? You can see a JSON Schema as a diagram in the free [schema visualizer](https://www.schematica.io/app/json-schema-visualizer?utm_source=schema-breakcheck&utm_medium=oss&utm_campaign=pr-comment). CoreModels keeps a schema's version history, with review and approval on team plans. (Both are made by the company behind this tool.)";

const hex = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

/** Spells out control characters, line separators, and characters that hide or reorder text. */
function visible(s: string): string {
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, hex)
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
}

/** Safe in a terminal and in a CI log, where `##[...]` and `::...::` can be commands. */
export function plain(s: string): string {
  return visible(s).replaceAll('##[', '##\\[').replaceAll('::', ':\\:');
}

/** Escapes workflow-command data so text from a pull request cannot start another command. */
export function escapeCommandData(s: string): string {
  return s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll('##[', '##\\[').replaceAll('::', ':\\:');
}

/** Escapes workflow-command property values (such as `file` and `title`). */
export function escapeCommandProperty(s: string): string {
  return s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(':', '%3A').replaceAll(',', '%2C').replaceAll('##[', '##\\[');
}

/** GitHub workflow commands for breaking changes, capped so a large diff stays within step annotation limits. */
export function toAnnotations(r: Report, limit = ANNOTATION_LIMIT): string[] {
  const breaking = r.changes.filter((c) => c.class === 'breaking');
  const out = breaking.slice(0, limit).map((c) => {
    const props = [...(c.file === '' ? [] : [`file=${escapeCommandProperty(c.file)}`]), `title=${escapeCommandProperty(`schema-breakcheck ${c.rule}`)}`].join(',');
    const where = c.pointer === '' ? '' : ` ${plain(c.pointer)}`;
    const message = escapeCommandData(`${c.rule}${where}: ${plain(c.message)}`);
    return `::error ${props}::${message}`;
  });
  if (breaking.length > limit) {
    out.push(`::notice::${escapeCommandData(`schema-breakcheck found ${breaking.length} breaking changes; showing the first ${limit} as file annotations. See the job summary or run schema-breakcheck check for the full list.`)}`);
  }
  return out;
}

/** A code span: nothing from the pull request can become a link, a mention, HTML or a new line. */
export function code(s: string, max = 400): string {
  const t = visible(clip(s, max));
  const longest = Math.max(0, ...[...t.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  const pad = t.startsWith('`') || t.endsWith('`') || (t.startsWith(' ') && t.endsWith(' ')) ? ' ' : '';
  return `${fence}${pad}${t === '' ? '(empty)' : t}${pad}${fence}`;
}

function headline(r: Report): string {
  if (r.found === 0 && r.changes.length === 0) return 'No JSON Schema or dbt property files were found. Nothing was checked.';
  const n = (c: string): number => r.counts[c] ?? 0;
  const parts = `${n('breaking')} breaking, ${n('unknown')} unknown, ${n('warning')} warning, ${n('safe')} safe`;
  if (n('breaking') > 0) return `Breaking changes found: ${parts}.`;
  if (n('unknown') > 0) return `Some changes could not be judged: ${parts}.`;
  if (r.checked === 0) return 'Files were found, but none could be checked.';
  const scope = r.skipped.length > 0 ? ' in the files that could be checked' : '';
  return r.changes.length === 0 ? `No schema changes${scope}.` : `No breaking changes${scope}: ${parts}.`;
}

const tally = (r: Report): string => `checked ${r.checked} of ${r.found} files`;

export function toText(r: Report): string {
  const out: string[] = [];
  for (const c of r.changes) out.push(`${c.class.padEnd(8)} ${c.rule.padEnd(6)} ${plain(c.file)} ${plain(c.pointer)}`.trimEnd(), `         ${plain(c.message)}${c.proof ? ` Proof: ${c.proof}.` : ''}`);
  if (out.length > 0) out.push('');
  out.push(headline(r), ...r.notes);
  if (r.skipped.length > 0) out.push('Skipped:', ...r.skipped.map((s) => `  ${plain(s.file)}: ${plain(s.reason)}`));
  out.push(tally(r));
  return `${out.join('\n')}\n`;
}

export function toJson(r: Report): string {
  const { result, counts, changes, checked, found, skipped, notes } = r;
  const text = JSON.stringify({ result, class: r.class, counts, checked, found, skipped, notes, changes }, null, 2);
  // Still the same JSON: only the spelling of characters inside strings changes.
  return `${text
    .replace(/[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f]/g, hex)
    .replaceAll('##[', '#\\u0023[')
    .replaceAll('::', ':\\u003a')}\n`;
}

export function toMarkdown(r: Report, limit = COMMENT_LIMIT): string {
  const line = (c: Change): string => `- **${c.rule}** ${code(c.file)}${c.pointer === '' ? '' : ` ${code(c.pointer)}`}<br>${code(c.message, 600)}`;
  const tail: string[] = r.notes.flatMap((n) => ['', n]);
  if (r.skipped.length > 0) {
    const most = limit === Infinity ? r.skipped.length : 20;
    tail.push('', '**Skipped**', '', ...r.skipped.slice(0, most).map((s) => `- ${code(s.file, 200)}: ${code(s.reason, 200)}`));
    if (r.skipped.length > most) tail.push(`- and ${r.skipped.length - most} more skipped files, not listed here`);
  }
  tail.push('', tally(r));
  const head = ['### schema-breakcheck', '', headline(r)];
  // 500 characters are kept for the headings between the lists and the note about what was cut.
  let room = limit - [...head, ...tail].join('\n').length - 500;
  const body: string[] = [];
  let shown = 0;
  for (const cls of CLASS_ORDER) {
    const lines: string[] = [];
    for (const c of r.changes.filter((x) => x.class === cls)) {
      const l = line(c);
      if (room < l.length + 1) {
        room = 0;
        break;
      }
      room -= l.length + 1;
      lines.push(l);
    }
    shown += lines.length;
    if (lines.length === 0) continue;
    if (cls === 'safe') body.push('', '<details><summary>safe</summary>', '', ...lines, '', '</details>');
    else body.push('', `**${cls}**`, '', ...lines);
  }
  if (shown < r.changes.length) {
    body.push('', `...and ${r.changes.length - shown} more (${r.changes.length} changes in all). The most serious ones are listed first. Run schema-breakcheck check to see all of them.`);
  }
  return `${[...head, ...body, ...tail].join('\n')}\n`;
}

/** Is there anything a reviewer should look at? */
export function worthAComment(r: Report): boolean {
  return r.result !== 'safe' && r.result !== 'no-files';
}

export function toComment(r: Report, coremodelsLink = true): string {
  if (!worthAComment(r)) return `${MARKER}\nThe changes reported here earlier are gone.\n\n${toMarkdown(r, COMMENT_LIMIT - 200)}`;
  const extra = coremodelsLink && (r.counts.breaking ?? 0) > 0 ? `\n${COREMODELS_LINE}\n` : '';
  return `${MARKER}\n${toMarkdown(r, COMMENT_LIMIT - MARKER.length - extra.length - 2)}${extra}`;
}
