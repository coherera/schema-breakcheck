/** `pick` takes one of a list, `int` a whole number below `below`, and `chance` is true that often. */
export function random(seed: number): { pick<T>(list: T[]): T; chance(p: number): boolean; int(below: number): number };

export const DRAFTS: Record<string, string>;

/** Makes a random schema, and random edits of it. */
export class Generator {
  constructor(r: ReturnType<typeof random>, draft: string);
  document(): unknown;
  edit(old: unknown): { now: unknown };
}
