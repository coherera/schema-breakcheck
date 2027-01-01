# Contributing

Issues and pull requests are welcome. A sentence of what and why is enough, and no template is required.

```sh
npm ci
npm run quick     # before a push: build, typecheck and the tests near what you changed, in seconds
npm test          # every test, builds dist/ first, a few minutes
npm run demo      # rewrites the example in README.md from a real run
```

## What runs when

| When | What runs | About |
|---|---|---|
| Before you push | `npm run quick`, by hand | 30 s or less |
| Pull request that changes documentation only | README example, package list, Node 20 | 1 min |
| Any other pull request, and every push to main | typecheck, every test on Node 22 and 24, Node 20, a short fuzz with a fixed seed | 3 min |
| Every night on main, and by hand | the same, with 60,000 pairs for each fuzzer and the date as seed | 10 min |
| Release | all of the above on the tagged commit, then the publish checks | 20 min |

Documentation means the Markdown files at the top of the repository and the issue and pull request templates. `docs/RULES.md` is not on that list, because the tests read it. If you change a slow test file, `npm run quick` runs all of it and takes longer.

The `gate` check sums up a run. A failed fuzz job prints the command that repeats it.

- `dist/` is committed because the Action runs from it. Commit the rebuilt files with your change.
- [docs/RULES.md](docs/RULES.md) is the contract. A change in behaviour needs a change there and a test for the rule.
- A file that is added to `dist/` or taken out of it goes into `scripts/package-files.txt` too.
- When the tool cannot decide, it reports `unknown`. It must never report `safe` instead.
- Sign off each commit with `git commit -s`. This certifies the [Developer Certificate of Origin](https://developercertificate.org/).

This line is a test of the CI tiers.
