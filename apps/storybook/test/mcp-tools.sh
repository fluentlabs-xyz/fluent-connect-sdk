#!/bin/sh
# Starts the Storybook dev server on a free port it picks, or on STORYBOOK_PORT, asks its MCP
# endpoint for its tools with `tools/list`, prints their names and exits 0 when `docs-list` is
# among them. Stops the server on exit. A developer's Storybook on 6006 does not get in the way.
# Refuses to run when something already listens on STORYBOOK_PORT, since its answer would not be
# this app's.
set -eu

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
# Port 0 asks the system for a free port; the server below takes it once this probe has closed.
PORT="${STORYBOOK_PORT:-$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')}"
ORIGIN="http://localhost:$PORT"
MCP="$ORIGIN/mcp"
WORK=$(mktemp -d)
SERVER=""

stop() {
  if [ -n "$SERVER" ]; then
    kill "$SERVER" 2>/dev/null || true
    wait "$SERVER" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap stop EXIT INT TERM

if curl -s -o /dev/null --max-time 2 "$ORIGIN/"; then
  echo "port $PORT is already in use: stop the server on it first" >&2
  exit 2
fi

cd "$APP_DIR"
./node_modules/.bin/storybook dev -p "$PORT" --ci >"$WORK/server.log" 2>&1 &
SERVER=$!

# The index answers once the server has indexed the stories; three minutes covers a cold start.
tries=0
until curl -sf -o /dev/null --max-time 2 "$ORIGIN/index.json"; do
  tries=$((tries + 1))
  if [ "$tries" -ge 180 ] || ! kill -0 "$SERVER" 2>/dev/null; then
    echo "the dev server did not start; its log:" >&2
    cat "$WORK/server.log" >&2
    exit 1
  fi
  sleep 1
done

# A Streamable HTTP request: the answer is JSON or a `text/event-stream` of `data:` lines.
post() {
  curl -sS --max-time 30 -D "$WORK/headers" -o "$WORK/body" \
    -H "Content-Type: application/json" \
    -H "Accept: application/json, text/event-stream" \
    ${SESSION:+-H "mcp-session-id: $SESSION"} \
    -X POST --data "$1" "$MCP" || true
}

json() {
  if grep -q '^data: ' "$WORK/body"; then sed -n 's/^data: //p' "$WORK/body"; else cat "$WORK/body"; fi
}

SESSION=""
post '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mcp-tools-check","version":"1.0.0"}}}'
SESSION=$(tr -d '\r' <"$WORK/headers" | sed -n 's/^[Mm][Cc][Pp]-[Ss]ession-[Ii][Dd]: *//p' | head -n 1)
post '{"jsonrpc":"2.0","method":"notifications/initialized"}'
post '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

names=$(json | jq -r '.result.tools[]?.name' 2>/dev/null || true)
if [ -z "$names" ]; then
  echo "$MCP answered tools/list with no tool list:" >&2
  head -c 2000 "$WORK/body" >&2
  echo >&2
  exit 1
fi

echo "$names"
echo "$names" | grep -qx 'docs-list'
