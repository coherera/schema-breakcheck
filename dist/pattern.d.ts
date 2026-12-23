/** Does a property name match a pattern? Undefined when that cannot be said, or not without the risk of a very slow match. */
export declare function matches(pattern: string, name: string): boolean | undefined;
/** True only when no name can match both. */
export declare function disjoint(p: string, q: string): boolean;
