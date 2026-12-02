#!/bin/sh
# Checks the story index the static build writes, storybook-static/index.json, for the widget
# product components: those that render from props, then those that load their own data, then the
# clickable account. Prints
# every offender and exits 1 when there is one; exits 2 when the index is missing.
#
#   sh test/components-index-json.sh present      each component has at least one story
#   sh test/components-index-json.sh all-states   each component has an entry: id --all-states, named after it
#   sh test/components-index-json.sh docs         the index has no Docs entry
#   sh test/components-index-json.sh sidebar      each component's one sidebar entry is its --all-states story
#   sh test/components-index-json.sh pairs        each component has a Desktop and Mobile pair, and
#                                                 every story but the gallery and Playground is in one
#   sh test/components-index-json.sh state-tags   no state story carries `dev` or `autodocs`
#   sh test/components-index-json.sh playground   each component has a story named Playground
#   sh test/components-index-json.sh accounts     WalletMenuActionCard has the states Disconnected,
#                                                 Fluent ID and Fluent ID with External wallet
#   sh test/components-index-json.sh balances     WalletMenuActionCard has a state starting with
#                                                 Balances loading and one with Balances failed
set -eu

INDEX="$(dirname "$0")/../storybook-static/index.json"
TITLES='["Connect/AccountAvatar","Connect/FluentWidgetConnectButton","Connect/FluentBranch",
"Wallet menu/FluentAccountDrawer","Tokens/AmountCard","Tokens/SendTokenForm",
"Review/ReviewDialog","Review/TransactionReviewScreen","Review/SignatureReviewModal",
"Activity/FluentActivityDetail","Activity/SentTransferDetail",
"Activity/DepositSwapActivityDetail","Activity/ActivityTokenTile","Bridging/HistoryRow",
"Bridging/BridgeTokenPicker","Bridging/BridgeWalletPicker","Bridging/BridgeActivityDetail",
"Bridging/DepositSteps","Bridging/SwapperOnRampDialog",
"Wallet menu/WalletMenuActionCard","Wallet menu/WalletMenuActivity",
"Wallet menu/WalletMenuTokenList","Tokens/AddTokenForm","Bridging/BridgeForm",
"Bridging/BridgeScreen","Connect/InlineConnectModal","Catalog/Clickable UI"]'
CARD="Wallet menu/WalletMenuActionCard"

case "${1:-}" in
present)
  filter='$titles[] as $t
    | select(any(.entries[]; .type == "story" and .title == $t) | not)
    | "no story: \($t)"'
  ;;
all-states)
  filter='$titles[] as $t | ($t | split("/") | last) as $c
    | select(any(.entries[]; .type == "story" and .title == $t
        and (.id | endswith("--all-states")) and .name == $c) | not)
    | "no one-entry gallery: \($t)"'
  ;;
docs)
  filter='.entries[] | select(.type == "docs") | "docs entry: \(.id)"'
  ;;
sidebar)
  # The sidebar lists an entry that carries `dev`, and a docs entry whatever its tags. The one
  # entry it shows must be the component's `--all-states` story, named after it.
  filter='$titles[] as $t | ($t | split("/") | last) as $c
    | [.entries[] | select(.title == $t and (.type == "docs" or (.tags | index("dev"))))] as $shown
    | select(($shown | length) != 1 or ($shown[0] | .type != "story"
        or (.id | endswith("--all-states") | not) or .name != $c))
    | "\($shown | length) sidebar entries, not its --all-states story alone: \($t) (\([$shown[].id] | join(", ")))"'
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
accounts)
  # A state is its Desktop story; `pairs` holds each to its Mobile one.
  filter='["Disconnected", "Fluent ID", "Fluent ID with External wallet"][] as $s
    | select(any(.entries[]; .type == "story" and .title == $card and .name == "\($s) · Desktop")
        | not)
    | "no state \($s): \($card)"'
  ;;
balances)
  filter='["Balances loading", "Balances failed"][] as $s
    | select(any(.entries[]; .type == "story" and .title == $card and (.name | startswith($s))
        and (.name | endswith(" · Desktop"))) | not)
    | "no state starting with \($s): \($card)"'
  ;;
*)
  echo "usage: $0 present|all-states|docs|sidebar|pairs|state-tags|playground|accounts|balances" >&2
  exit 2
  ;;
esac

if [ ! -f "$INDEX" ]; then
  echo "missing $INDEX: build the Storybook first" >&2
  exit 2
fi

out=$(jq -r --argjson titles "$TITLES" --arg card "$CARD" "$filter" "$INDEX")
if [ -n "$out" ]; then
  echo "$out"
  exit 1
fi
