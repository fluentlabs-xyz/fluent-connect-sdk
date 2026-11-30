#!/bin/sh
# Runs `test:stories`, the stories as browser tests, and checks that every story of the
# primitives ran and passed: the run exits 0, no test failed, and each story entry under
# Primitives/ in storybook-static/index.json has a passed test of the same name in its story
# file. Prints every story without one and exits 1; exits 2 when the index is missing.
#
#   sh test/stories-browser-run.sh      from apps/storybook, after the Storybook build
set -eu

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
INDEX="$APP_DIR/storybook-static/index.json"
REPORT="$APP_DIR/tmp/stories-browser-run.json"

if [ ! -f "$INDEX" ]; then
  echo "missing $INDEX: build the Storybook first" >&2
  exit 2
fi

if ! jq -e '.scripts["test:stories"] | type == "string"' "$APP_DIR/package.json" >/dev/null; then
  echo "no test:stories script in $APP_DIR/package.json" >&2
  exit 1
fi

mkdir -p "$APP_DIR/tmp"
rm -f "$REPORT"
cd "$APP_DIR"
pnpm run test:stories --reporter=default --reporter=json --outputFile.json="$REPORT"

if [ ! -f "$REPORT" ]; then
  echo "test:stories wrote no JSON report" >&2
  exit 1
fi

# Each Primitives/ story, as "<story file name>\t<story name>", that has no passed test of that
# name in that file.
out=$(jq -r --slurpfile report "$REPORT" '
  [$report[0].testResults[] | (.name | split("/") | last) as $file
    | .assertionResults[] | select(.status == "passed") | "\($file)\t\(.title)"] as $passed
  | ($report[0].numFailedTests) as $failed
  | (if $failed > 0 then "failed tests: \($failed)" else empty end),
    (.entries[] | select(.type == "story" and (.title | startswith("Primitives/")))
      | ((.importPath | split("/") | last) + "\t" + .name) as $key
      | select(IN($passed[]; $key) | not)
      | "no passed browser test: \(.id)")
' "$INDEX")

if [ -n "$out" ]; then
  echo "$out"
  exit 1
fi
