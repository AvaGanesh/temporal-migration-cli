#!/usr/bin/env bash
# Re-fetches a narrow slice of n8n-io/n8n (just the workflow package, not the
# whole ~1GB monorepo) and runs the real published temporal-migrate package
# against it. Nothing is written to disk — `plan` only ever prints/exports a
# diff.
set -euo pipefail

TARGET_DIR="${1:-./n8n}"

git clone --depth 1 --filter=blob:none --sparse https://github.com/n8n-io/n8n.git "$TARGET_DIR"
(cd "$TARGET_DIR" && git sparse-checkout set packages/workflow)

npx temporal-migrate@latest scan "$TARGET_DIR/packages/workflow"
npx temporal-migrate@latest plan "$TARGET_DIR/packages/workflow" --library luxon --json plan.json

echo
echo "Full plan (diffs + manual-review reasons + coherence warnings) written to plan.json"
