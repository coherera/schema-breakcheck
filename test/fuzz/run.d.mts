import type { diffJsonSchema, summarize } from '../../src/index.js';
interface Stats { pairs: number; judged: number; broke: number; wrong: number; hits: { seed: string; says: string; data: unknown; why: string; old: unknown; now: unknown }[] }
export function judges(): (draft: string, schema: unknown) => ((data: unknown) => boolean | undefined) | undefined;
export function fuzz(tool: { diffJsonSchema: typeof diffJsonSchema; summarize: typeof summarize }, options: { pairs: number; seed: number; show?: number; definitions?: 'public' }): Stats;
