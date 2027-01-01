#!/usr/bin/env bash
# Makes a small repository, runs git and schema-breakcheck in it, and puts what they print into README.md
# between the demo markers. Run "npm run build" first.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=demo GIT_AUTHOR_EMAIL=demo@example.com GIT_COMMITTER_NAME=demo GIT_COMMITTER_EMAIL=demo@example.com

cd "$work"
git init -q -b main
mkdir -p schemas models
cat > schemas/common.json <<'JSON'
{
  "$defs": {
    "currency": { "enum": ["EUR", "GBP", "USD"] }
  }
}
JSON
for name in invoice refund; do
  cat > "schemas/$name.schema.json" <<'JSON'
{
  "type": "object",
  "properties": {
    "amount": { "type": "number" },
    "currency": { "$ref": "common.json#/$defs/currency" }
  }
}
JSON
done
echo 'name: shop' > dbt_project.yml
echo 'select 1 as order_id' > models/orders.sql
cat > models/orders.yml <<'YAML'
models:
  - name: orders
    config:
      contract:
        enforced: true
    columns:
      - name: order_id
        data_type: integer
      - name: placed_at
        data_type: timestamp
YAML
git add -A
git commit -q -m base
git checkout -q -b topic
sed 's/"GBP", //' schemas/common.json > next && mv next schemas/common.json
sed 's/data_type: timestamp/data_type: date/' models/orders.yml > next && mv next models/orders.yml
git commit -q -a -m topic

{
  echo '<!-- demo:start (written by scripts/make-demo.sh, do not edit) -->'
  echo
  echo '**Without it**, the reviewer sees two changed lines:'
  echo
  echo '```console'
  echo '$ git diff --unified=0 main'
  git diff --unified=0 main | grep -v '^index '
  echo '```'
  echo
  echo '**With it**, the reviewer sees what breaks. Nobody edited the invoice and refund schemas; they take the currency from `common.json` through a `$ref`:'
  echo
  echo '```console'
  echo '$ schema-breakcheck check --base main'
  code=0
  node "$root/dist/cli.js" check --base main || code=$?
  echo '$ echo $?'
  echo "$code"
  echo '```'
  echo
  echo '<!-- demo:end -->'
} > "$work/demo.md"

awk -v demo="$work/demo.md" '
  /^<!-- demo:start/ { while ((getline line < demo) > 0) print line; skip = 1 }
  !skip { print }
  /^<!-- demo:end/ { skip = 0 }
' "$root/README.md" > "$work/README.md"
cp "$work/README.md" "$root/README.md"
