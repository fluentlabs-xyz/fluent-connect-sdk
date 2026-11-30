#!/bin/sh
# Checks the story index the static build writes, storybook-static/index.json, for the
# primitives of packages/connect/src/components/ui/. Prints every offender and exits 1 when
# there is one; exits 2 when the index is missing.
#
#   sh test/index-json.sh all-states   each primitive has one entry: id --all-states, named after it
#   sh test/index-json.sh tags         no state story carries `dev`
#   sh test/index-json.sh pairs        each primitive has at least one Desktop and Mobile pair
#   sh test/index-json.sh unpaired     every story but the gallery and Playground is in a pair
#   sh test/index-json.sh playground   each primitive has a story named Playground
#   sh test/index-json.sh docs         each primitive has a Docs page
#   sh test/index-json.sh autodocs     the gallery and Playground carry `autodocs`, no state story does
#   sh test/index-json.sh sidebar      each primitive has exactly one entry the sidebar shows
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
  filter='.entries[] | select(.type == "story" and (.title | IN($titles[])))
    | select((.name | test(" · (Desktop|Mobile)$")) and (.tags | index("dev")))
    | "state story tagged dev: \(.id)"'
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
docs)
  filter='$titles[] as $t
    | select(any(.entries[]; .type == "docs" and .title == $t) | not)
    | "no Docs page: \($t)"'
  ;;
autodocs)
  filter='[.entries[] | select(.type == "story" and (.title | IN($titles[])))]
    | (.[] | select((.name | test(" · (Desktop|Mobile)$")) and (.tags | index("autodocs")))
        | "state story tagged autodocs: \(.id)"),
      (.[] | select(((.id | endswith("--all-states")) or .name == "Playground")
          and ((.tags | index("autodocs")) | not))
        | "not on the Docs page: \(.id)")'
  ;;
sidebar)
  # The sidebar lists an entry that carries `dev`; a docs entry counts whatever its tags, so a
  # component left with a Docs page and a story beside it is still two entries.
  filter='$titles[] as $t
    | [.entries[] | select(.title == $t and (.type == "docs" or (.tags | index("dev"))))] as $shown
    | select($shown | length != 1)
    | "\($shown | length) sidebar entries, not 1: \($t) (\([$shown[].id] | join(", ")))"'
  ;;
*)
  echo "usage: $0 all-states|tags|pairs|unpaired|playground|docs|autodocs|sidebar" >&2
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
