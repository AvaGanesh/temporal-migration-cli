#!/usr/bin/env bash
# Re-fetches a narrow slice of RocketChat/Rocket.Chat (just enough to contain
# its real moment.js usage, not the whole ~2.2GB monorepo) and runs the real
# published temporal-migrate package against it. Nothing is written to disk —
# `plan` only ever prints/exports a diff.
set -euo pipefail

TARGET_DIR="${1:-./rocketchat}"

git clone --depth 1 --filter=blob:none --sparse https://github.com/RocketChat/Rocket.Chat.git "$TARGET_DIR"
(cd "$TARGET_DIR" && git sparse-checkout set apps/meteor/server)

npx temporal-migrate@latest scan "$TARGET_DIR/apps/meteor/server"
npx temporal-migrate@latest plan "$TARGET_DIR/apps/meteor/server" --library moment --json plan.json

echo
echo "Full plan (diffs + manual-review reasons + coherence warnings) written to plan.json"
