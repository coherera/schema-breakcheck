/** Most serious first. */
export const CLASS_ORDER = ['breaking', 'unknown', 'warning', 'safe'];
/** The class of every rule in docs/RULES.md with a fixed class. JS018 and JS020 take theirs from the change. A test compares this table with that file. */
export const RULES = {
    JS001: 'breaking',
    JS002: 'safe',
    JS003: 'breaking',
    JS004: 'warning',
    JS005: 'breaking',
    JS006: 'warning',
    JS007: 'breaking',
    JS008: 'warning',
    JS009: 'breaking',
    JS010: 'warning',
    JS011: 'breaking',
    JS012: 'warning',
    JS013: 'warning',
    JS014: 'breaking',
    JS015: 'warning',
    JS016: 'breaking',
    JS017: 'safe',
    JS019: 'warning',
    JS021: 'warning',
    JS900: 'unknown',
    JS901: 'unknown',
    JS902: 'unknown',
    JS903: 'unknown',
    DBT001: 'breaking',
    DBT002: 'warning',
    DBT003: 'breaking',
    DBT004: 'warning',
    DBT005: 'breaking',
    DBT006: 'warning',
    DBT007: 'breaking',
    DBT008: 'warning',
    DBT009: 'warning',
    DBT010: 'safe',
    DBT011: 'safe',
    DBT012: 'safe',
    DBT013: 'breaking',
    DBT014: 'breaking',
    DBT015: 'breaking',
    DBT016: 'warning',
    DBT017: 'safe',
    DBT018: 'breaking',
    DBT019: 'unknown',
    DBT020: 'breaking',
    DBT900: 'unknown',
    DBT901: 'unknown',
    DBT902: 'unknown',
};
/** The one place that calls a change safe, and it does so only for a proof. `cls`: for the rules whose class depends on the change. */
export function classFor(rule, proof, cls = RULES[rule]) {
    return cls === undefined || (cls === 'safe' && proof === undefined) ? 'unknown' : cls;
}
export function change(rule, file, pointer, message, proof, cls) {
    // The dbt rules do not name their proofs yet.
    if (rule.startsWith('DBT') && proof === undefined)
        return { rule, class: RULES[rule] ?? 'unknown', file, pointer, message };
    const is = classFor(rule, proof, cls);
    return { rule, class: is, file, pointer, message, ...(is === 'safe' ? { proof: proof } : {}) };
}
export function summarize(changes) {
    const counts = { breaking: 0, unknown: 0, warning: 0, safe: 0 };
    for (const c of changes)
        counts[c.class] = (counts[c.class] ?? 0) + 1;
    return { class: CLASS_ORDER.find((c) => (counts[c] ?? 0) > 0) ?? 'safe', counts };
}
