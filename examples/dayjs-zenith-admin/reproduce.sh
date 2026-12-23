#!/usr/bin/env bash
# Re-fetches a narrow slice of iwangbowen/zenith-admin (just the source
# directories, not its lockfiles/build output) and runs the real published
# temporal-migrate package against it. Nothing is written to disk — `plan`
# only ever prints/exports a diff.
set -euo pipefail

TARGET_DIR="${1:-./zenith-admin}"

git clone --depth 1 --filter=blob:none --sparse https://github.com/iwangbowen/zenith-admin.git "$TARGET_DIR"
(cd "$TARGET_DIR" && git sparse-checkout set packages/web/src packages/server/src packages/shared/src)

npx temporal-migrate@latest scan "$TARGET_DIR/packages"
npx temporal-migrate@latest plan "$TARGET_DIR/packages" --library dayjs --json plan.json

echo
echo "Full plan (diffs + manual-review reasons + coherence warnings) written to plan.json"
