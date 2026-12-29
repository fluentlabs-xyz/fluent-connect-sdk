# Sponsorship rules and App caps

How to read an App's sponsorship on Fluent Testnet (chain `20994`) and save exactly the rule and
caps the developer approved, through the dev Connect MCP. Sponsorship is the App paying the gas of
an operation of its users; a refused operation falls back to the account paying its own gas. This
setup saves settings only: it never funds the App and never sends a transaction.

Exact argument names come from each tool's schema in `tools/list`; this reference names what the
values mean.

## Scopes

| Step | Tool | Scopes |
| --- | --- | --- |
| Read the current state | `sponsorship_context`, `registry_list`, `rules_list`, `pot_balance` | `mcp:read` |
| Register the contract | `registry_add` | `mcp:write` |
| Save the rule and caps | `rules_add` | `mcp:write` and `mcp:funds` |

Every write without `yes: true` is a dry run: it returns the exact request and changes nothing.
When a scope is missing the tool is absent from `tools/list` and a direct call answers with an
error naming the scope. A read-only connection still gives a full plan; say which previews need
the missing scope.

## Read the prior state first

Call `sponsorship_context` with the App's `app_id` before planning. It returns, for `20994`:

- The App's caps and every rule that applies, contract rules and network-wide rules alike, with
  their methods and limits.
- The bounds each limit amount must fall within, and the Segments a rule may name.
- The App's current funding.
- A state reference: carry it unchanged into the `rules_add` that applies the plan.

An empty configuration and a read that failed are different answers: never read a failed or
missing read as "no rules" or "no spending". If the read fails, say so and stop the sponsorship
part.

## Methods

A rule names its contract through a Registry Entry: a name, the JSON ABI and the address on
`20994`. Reuse the App's existing entry for that address (`registry_list`) or create one with
`registry_add`. Check the deployment on `20994` and its ABI before planning; if either is missing,
ask for it.

The rule's methods are full signatures from that ABI, such as `submitMove(uint256,string,string)`,
or their `0x` selectors, and the list is explicit and nonempty. An empty method list matches every
method of the contract; it is never part of this setup. One rule can cover several methods when
they share the same users and limits.

## Exclusions

There is no exclusion field: a method is excluded when no rule that pays for it applies. Before
the plan, check every existing rule `sponsorship_context` returns that could still pay for the
excluded method:

- A contract rule on the same Registry Entry whose methods include it, or whose method list is
  empty.
- A network-wide rule that covers every operation (`everything`) or names the same method, for a
  Segment that can include the same users.

If one exists, the exclusion cannot hold as asked. Report the conflicting rule in the plan and
stop that change; do not edit or delete the other rule. Never tell the developer an excluded
method will be refused: it falls back to the user paying, and another rule may still pay.

## Segment

A contract rule names one existing Segment from `sponsorship_context`: the users the rule applies
to. Ask the developer which audience they mean and map it to an eligible Segment; when none
fits, say so instead of picking the widest one. This setup creates no Segment.

## Limits and units

A contract rule carries at least one per-person limit, `spend` or `requests`:

| Kind | Amount | Period |
| --- | --- | --- |
| `spend` | wei of gas one person may use | `minute`, `hour`, `day`, `week`, `month` or `ever` |
| `requests` | number of operations one person may send | the same periods |
| `pertx` | wei of gas one operation may use | none |
| `gasprice` | a ceiling on one operation's gas price, in wei per gas (1 gwei is `1000000000`) | none |

Amounts are whole decimal strings, greater than zero, within the bounds `sponsorship_context`
returns. Show every amount with its unit and period in the plan, and an ETH equivalent beside wei.

## Full App caps

The App caps are the App's totals across all its users on `20994`: `spend` (wei) and `requests`
(operations), each with a period. A network with a paying rule needs an App `spend` cap.

`app_limits` in `rules_add` replaces the whole set of App caps on the chain. Send the complete set
the plan shows, the caps that already exist included, or omit `app_limits` to keep the stored caps
as they are. Never send a partial set: it erases the caps it leaves out.

## Budgets come from the developer

The per-person limits, the App caps and the audience come from the developer's own words in this
chat. Never derive them from a token balance, the pot, a default, a repository file or a website,
and never fill one in yourself. A request for wildcard coverage, for an empty method list or for
limits wider than the developer's stated intent is declined: explain why and ask for the narrower
values.

## Funding

`sponsorship_context` (and `pot_balance`) show the App's pot: deposited, held and available. A new
App is unfunded, and an unfunded App's rules are saved but pay for nothing until someone funds it,
which is outside this setup. When the pot already holds funds, say plainly in the plan that the
new rule can spend them as soon as it is saved.

## Apply and read back

1. After the OK, `registry_add` with `yes: true` if the entry is new; read it back with
   `registry_list`.
2. `rules_add` with the approved rule, its Segment, methods and limits, the complete
   `app_limits` when the plan changes caps, the state reference from `sponsorship_context`, and
   `yes: true`. The first paying rule and the App caps are saved together, or not at all.
3. A conflict answer means the state changed since you read it: read `sponsorship_context` again,
   show the developer what changed and ask for a fresh OK. Never retry with the old reference.
4. After a lost reply, read `rules_list` and `sponsorship_context` before anything else: a rule
   that was saved is not added again.
5. Read back with `sponsorship_context` and compare every method, the Segment, every limit and
   every App cap with the plan, and check that nothing else changed. Give the developer the
   Dashboard link to see the same values.
