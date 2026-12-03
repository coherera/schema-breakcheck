# Corpus

`cases.json` was written from [docs/RULES.md](../../docs/RULES.md) by another author, who had not seen the engine, and the engine was written without seeing the cases.

`test/corpus.test.ts` runs every case and compares the overall class and the set of rule IDs that are not `safe`. Do not edit a case to make the engine pass. If a case is wrong, say why in the pull request that changes it.
