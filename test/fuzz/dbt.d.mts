import type { diffDbt, summarize } from '../../src/index.js';
interface Kind { pairs: number; broke: number; calm: number }
interface Stats { pairs: number; verdicts: Record<string, number>; judged: number; broke: number; excused: number; wrong: number; unjudged: number; same: number; kinds: Record<string, Kind>; written: Record<string, number>; hits: { says: string; why: string; settings: unknown; old: unknown; now: unknown }[] }
export function fuzzDbt(tool: { diffDbt: typeof diffDbt; summarize: typeof summarize }, opts: { pairs: number; seed: number; show?: number }): Stats;
