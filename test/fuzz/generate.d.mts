/** `pick` takes one of a list, `int` a whole number below `below`, and `chance` is true that often. */
export function random(seed: number): { pick<T>(list: T[]): T; chance(p: number): boolean; int(below: number): number };
