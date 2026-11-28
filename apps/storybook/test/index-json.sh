#!/bin/sh
# Checks the story index the static build writes, storybook-static/index.json, for the
# primitives of packages/connect/src/components/ui/. Prints every offender and exits 1 when
# there is one; exits 2 when the index is missing.
#
#   sh test/index-json.sh all-states   each primitive has one entry: id --all-states, named after it
#   sh test/index-json.sh tags         no state story carries `dev`, every --all-states entry does
#   sh test/index-json.sh pairs        each primitive has at least one Desktop and Mobile pair
#   sh test/index-json.sh unpaired     every story but the gallery and Playground is in a pair
#   sh test/index-json.sh playground   each primitive has a story named Playground
set -eu

INDEX="$(dirname "$0")/../storybook-static/index.json"
TITLES='["Primitives/Button","Primitives/Dialog","Primitives/Drawer","Primitives/Field",
"Primitives/Label","Primitives/Select","Primitives/Separator","Primitives/Spinner",
"Primitives/Switch","Primitives/Tabs","Primitives/Toast","Primitives/Tooltip"]'

case "${1:-}" in
all-states)
  filter='$titles[] as $t | ($t | ltrimstr("Primitives/")) as $c
    | select(any(.entries[]; .type == "story" and .title == $t
        and (.id | endswith("--all-states")) and .name == $c) | not)
    | "no one-entry gallery: \($t)"'
  ;;
tags)
  filter='[.entries[] | select(.type == "story" and (.title | IN($titles[])))]
    | (.[] | select((.name | test(" · (Desktop|Mobile)$")) and (.tags | index("dev")))
        | "state story tagged dev: \(.id)"),
      (.[] | select((.id | endswith("--all-states")) and ((.tags | index("dev")) | not))
        | "gallery without dev: \(.id)")'
  ;;
pairs)
  filter='$titles[] as $t
    | [.entries[] | select(.type == "story" and .title == $t) | .name] as $n
    | [$n[] | capture("^(?<s>.+) · Desktop$").s] as $d
    | [$n[] | capture("^(?<s>.+) · Mobile$").s] as $m
    | select([$d[] | select(IN($m[]))] | length == 0)
    | "no Desktop and Mobile pair: \($t)"'
  ;;
unpaired)
  filter='[.entries[] | select(.type == "story" and (.title | IN($titles[])))] as $e
    | $e[]
    | select((.id | endswith("--all-states") | not) and .name != "Playground")
    | . as $s
    | if (.name | test("^.+ · (Desktop|Mobile)$") | not) then "unpaired: \(.title) / \(.name)"
      else
        (if (.name | endswith(" · Desktop")) then (.name | sub(" · Desktop$"; " · Mobile"))
         else (.name | sub(" · Mobile$"; " · Desktop")) end) as $other
        | if any($e[]; .title == $s.title and .name == $other) then empty
          else "unpaired: \(.title) / \(.name)" end
      end'
  ;;
playground)
  filter='$titles[] as $t
    | select(any(.entries[]; .type == "story" and .title == $t and .name == "Playground") | not)
    | "no Playground story: \($t)"'
  ;;
*)
  echo "usage: $0 all-states|tags|pairs|unpaired|playground" >&2
  exit 2
  ;;
esac

if [ ! -f "$INDEX" ]; then
  echo "missing $INDEX: build the Storybook first" >&2
  exit 2
fi

out=$(jq -r --argjson titles "$TITLES" "$filter" "$INDEX")
if [ -n "$out" ]; then
  echo "$out"
  exit 1
fi
