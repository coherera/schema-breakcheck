import type { Targets } from '../../src/check.js';
import type { diffSchemas } from '../../src/json-schema.js';
import type { summarize } from '../../src/index.js';
interface Stats { pairs: number; verdicts: Record<string, number>; judged: number; broke: number; excused: number; wrong: number; unjudged: number; same: number; where: Record<string, number>; features: Record<string, { pairs: number; judged: number; broke: number }>; written: Record<string, number>; hits: { says: string; draft: string; data?: unknown; old: Record<string, unknown>; now: Record<string, unknown> }[] }
export function fuzzNames(tool: { diffSchemas: typeof diffSchemas; Targets: typeof Targets; summarize: typeof summarize }, opts: { pairs: number; seed: number; show?: number; only?: string }): Stats;
/** What `only` can be: each pair then has it. */
export const FEATURES: string[];
export function judges(): (draft: string, files: Record<string, unknown>, at?: Record<string, string>) => ((data: unknown) => boolean | undefined) | undefined;
