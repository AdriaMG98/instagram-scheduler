#!/usr/bin/env bash
# Reproduces the README demo against a FAKE Instagram API on 127.0.0.1 (demo/fake-graph.mjs).
# It never talks to Meta. Run it from anywhere: bash demo/demo.sh
# It ignores any IG_* / IGS_* variables you may have set, works in a fresh mktemp folder (shown as <demo>)
# and deletes it on exit.
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
for v in $(compgen -e | grep -E '^IGS?_' || true); do unset "$v"; done
DEMO=$(mktemp -d "${TMPDIR:-/tmp}/igs-demo.XXXXXX")
FAKE=
trap 'kill $FAKE 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$DEMO"' EXIT
mkdir -p "$DEMO/bin" && cd "$DEMO"
ln -s "$REPO/bin/igs.mjs" bin/igs
ln -s "$REPO/bin/igs-mcp.mjs" bin/igs-mcp
export PATH="$DEMO/bin:$PATH" TZ=UTC IGS_QUEUE="$DEMO/queue.json"

node "$REPO/demo/fake-graph.mjs" "$DEMO/port" 2>/dev/null &
FAKE=$!
for _ in $(seq 50); do [ -s "$DEMO/port" ] && break; sleep 0.1; done
PORT=$(cat "$DEMO/port")
head -c 2048 /dev/zero > clip.mp4   # stands in for a real video

run() { echo "\$ $*"; "$@"; echo; }

main() {

run igs --version
echo '$ igs publish --type reel --media clip.mp4 --caption "New menu, out today #food"'
igs publish --type reel --media clip.mp4 --caption "New menu, out today #food"; echo
WHEN=$(date -u -d '+3 seconds' +%Y-%m-%dT%H:%M:%SZ)
echo "\$ igs schedule --type reel --media clip.mp4 --caption \"Friday special\" --at $WHEN"
igs schedule --type reel --media clip.mp4 --caption "Friday special" --at "$WHEN"; echo
run igs list
sleep 4
run igs run
echo "# from here on, the IG_* variables point to the fake API on 127.0.0.1"
export IG_ACCESS_TOKEN=fake-token IG_USER_ID=1000000000
export IG_GRAPH_URL="http://127.0.0.1:$PORT" IG_UPLOAD_URL="http://127.0.0.1:$PORT/upload"
echo
run igs run --publish
run igs list --all
run igs check
echo "\$ printf '{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\\n' | igs-mcp | grep -o '\"name\":\"[a-z_]*\"'"
printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | igs-mcp | grep -o '"name":"[a-z_]*"'
}
main 2>&1 | sed "s#$DEMO#<demo>#g"
