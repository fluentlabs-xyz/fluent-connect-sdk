#!/bin/sh
# Checks the story index the static build writes, storybook-static/index.json, for the widget
# product components that render from props (FLU-1794's scope list). Prints every offender and
# exits 1 when there is one; exits 2 when the index is missing.
#
#   sh test/components-index-json.sh present      each component has at least one story
#   sh test/components-index-json.sh sidebar      each component has exactly one entry the sidebar shows
#   sh test/components-index-json.sh pairs        each component has a Desktop and Mobile pair, and
#                                                 every story but the gallery and Playground is in one
#   sh test/components-index-json.sh state-tags   no state story carries `dev` or `autodocs`
#   sh test/components-index-json.sh playground   each component has a story named Playground
set -eu

INDEX="$(dirname "$0")/../storybook-static/index.json"
TITLES='["Connect/AccountAvatar","Connect/FluentWidgetConnectButton","Connect/FluentBranch",
"Wallet menu/FluentAccountDrawer","Tokens/AmountCard","Tokens/SendTokenForm",
"Review/ReviewDialog","Review/TransactionReviewScreen","Review/SignatureReviewModal",
"Activity/FluentActivityDetail","Activity/SentTransferDetail",
"Activity/DepositSwapActivityDetail","Activity/ActivityTokenTile","Bridging/HistoryRow",
"Bridging/BridgeTokenPicker","Bridging/BridgeWalletPicker","Bridging/BridgeActivityDetail",
"Bridging/DepositSteps","Bridging/SwapperOnRampDialog"]'

case "${1:-}" in
present)
  filter='$titles[] as $t
    | select(any(.entries[]; .type == "story" and .title == $t) | not)
    | "no story: \($t)"'
  ;;
sidebar)
  # The sidebar lists an entry that carries `dev`; a docs entry counts whatever its tags.
  filter='$titles[] as $t
    | [.entries[] | select(.title == $t and (.type == "docs" or (.tags | index("dev"))))] as $shown
    | select($shown | length != 1)
    | "\($shown | length) sidebar entries, not 1: \($t) (\([$shown[].id] | join(", ")))"'
  ;;
pairs)
  filter='[.entries[] | select(.type == "story" and (.title | IN($titles[])))] as $e
    | ($titles[] as $t
        | [$e[] | select(.title == $t) | .name] as $n
        | [$n[] | capture("^(?<s>.+) · Desktop$").s] as $d
        | [$n[] | capture("^(?<s>.+) · Mobile$").s] as $m
        | select([$d[] | select(IN($m[]))] | length == 0)
        | "no Desktop and Mobile pair: \($t)"),
      ($e[]
        | select((.id | endswith("--all-states") | not) and .name != "Playground")
        | . as $s
        | if (.name | test("^.+ · (Desktop|Mobile)$") | not) then "unpaired: \(.title) / \(.name)"
          else
            (if (.name | endswith(" · Desktop")) then (.name | sub(" · Desktop$"; " · Mobile"))
             else (.name | sub(" · Mobile$"; " · Desktop")) end) as $other
            | if any($e[]; .title == $s.title and .name == $other) then empty
              else "unpaired: \(.title) / \(.name)" end
          end)'
  ;;
state-tags)
  filter='.entries[] | select(.type == "story" and (.title | IN($titles[])))
    | select(.name | test(" · (Desktop|Mobile)$"))
    | select((.tags | index("dev")) or (.tags | index("autodocs")))
    | "state story tagged dev or autodocs: \(.id)"'
  ;;
playground)
  filter='$titles[] as $t
    | select(any(.entries[]; .type == "story" and .title == $t and .name == "Playground") | not)
    | "no Playground story: \($t)"'
  ;;
*)
  echo "usage: $0 present|sidebar|pairs|state-tags|playground" >&2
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
