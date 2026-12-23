type Judge = (data: unknown) => unknown;
export function conditions(rules?: string): string[];
export function byConvention(before: Judge, after: Judge, data: unknown, added: string[], names?: string[]): boolean;
export function without(data: unknown, added: string[]): unknown;
