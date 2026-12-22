# Contributing

Issues and pull requests are welcome. A sentence of what and why is enough, and no template is required.

```sh
npm ci
npm run typecheck
npm test          # builds dist/ first
npm run demo      # rewrites the example in README.md from a real run
```

- `dist/` is committed because the Action runs from it. Commit the rebuilt files with your change.
- [docs/RULES.md](docs/RULES.md) is the contract. A change in behaviour needs a change there and a test for the rule.
- A file that is added to `dist/` or taken out of it goes into `scripts/package-files.txt` too.
- When the tool cannot decide, it reports `unknown`. It must never report `safe` instead.
- Sign off each commit with `git commit -s`. This certifies the [Developer Certificate of Origin](https://developercertificate.org/).
