/** Does a property name match a pattern? Undefined when that cannot be said, or not without the risk of a very slow match. */
export function matches(pattern, name) {
    const unbounded = pattern.match(/[*+]|\{\d*,\d*\}/g)?.length ?? 0;
    if (name.length > 200 || pattern.length > 500 || unbounded > 3 || /\)[*+{]|\\[1-9k]/.test(pattern))
        return undefined;
    try {
        return new RegExp(pattern, 'u').test(name);
    }
    catch {
        return undefined;
    }
}
/** The text every match of a pattern begins with, as far as that is plain to see. */
function literalPrefix(pattern) {
    if (!pattern.startsWith('^') || pattern.includes('|'))
        return '';
    let out = '';
    for (let i = 1; i < pattern.length; i++) {
        let c = pattern[i];
        if (c === '\\' && /[^a-z0-9]/i.test(pattern[i + 1] ?? 'a'))
            c = pattern[++i];
        else if (!/[\w\-/:@ ]/.test(c))
            break;
        if (/[*?{]/.test(pattern[i + 1] ?? ''))
            break;
        out += c;
    }
    return out;
}
/** True only when no name can match both. */
export function disjoint(p, q) {
    const [a, b] = [literalPrefix(p), literalPrefix(q)];
    return a !== '' && b !== '' && !a.startsWith(b) && !b.startsWith(a);
}
