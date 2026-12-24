import type { Targets } from '../../src/check.js';
import type { diffSchemas } from '../../src/json-schema.js';
import type { summarize } from '../../src/index.js';
interface Stats { pairs: number; verdicts: Record<string, number>; judged: number; broke: number; wrong: number; hits: Record<string, unknown>[] }
export function fuzzReaders(tool: { diffSchemas: typeof diffSchemas; Targets: typeof Targets; summarize: typeof summarize }, opts: { pairs: number; seed: number; show?: number }): Stats;
