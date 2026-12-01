#!/bin/sh
# Runs the stories of src/screens/Account.stories.tsx as browser tests, through `test:stories` in
# headless Chromium, and checks that each walk named on the command line passed at both widths:
# its `Walk: <walk> · Desktop` and `Walk: <walk> · Mobile` stories each have a passed test. The
# walks are the `ACCOUNT_WALKS` of test/account-walks.ts. Prints every walk story without a passed
# test and exits 1; exits 2 when no walk is named.
#
#   sh test/account-walks-run.sh "Opens on Tokens" "Bridge and Back"      from apps/storybook
set -u

if [ "$#" -eq 0 ]; then
  echo "usage: $0 <walk> [<walk> ...]" >&2
  exit 2
fi

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPORT="$APP_DIR/tmp/account-walks-run.json"
STORY_FILE="screens/Account.stories.tsx"

# The walks as one alternation for `-t`, each with its regex characters escaped.
pattern=""
for walk in "$@"; do
  escaped=$(printf '%s' "$walk" | sed 's/[][\.*^$+?(){}|/]/\\&/g')
  pattern="${pattern:+$pattern|}$escaped"
done

mkdir -p "$APP_DIR/tmp"
rm -f "$REPORT"
cd "$APP_DIR" || exit 1
# A failing or missing story leaves its walk without a passed test, which the check below reports.
pnpm run test:stories --reporter=default --reporter=json --outputFile.json="$REPORT" \
  -t "Walk: ($pattern) · (Desktop|Mobile)" "$STORY_FILE"

passed=""
if [ -f "$REPORT" ]; then
  passed=$(jq -r --arg file "$STORY_FILE" '
    .testResults[] | select(.name | endswith("/" + $file))
    | .assertionResults[] | select(.status == "passed") | .title' "$REPORT")
fi

missing=""
for walk in "$@"; do
  for variant in Desktop Mobile; do
    name="Walk: $walk · $variant"
    if ! printf '%s\n' "$passed" | grep -qxF "$name"; then
      missing="$missing
no passed browser test: $name"
    fi
  done
done

if [ -n "$missing" ]; then
  printf '%s\n' "$missing" | sed '/^$/d'
  exit 1
fi
