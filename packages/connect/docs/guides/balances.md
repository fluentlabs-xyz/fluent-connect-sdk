# Balance changes

An App that gates a purchase on a token balance can pass `onBalancesChange` to `FluentWidget`
to invalidate its own chain reads when the widget observes new funds. The callback works for
a Fluent ID and an External wallet on the configured Network, with the account drawer open or
closed. It also observes decreases after spending, transfers from outside the widget, and
changes caused by a Deposit or a Fluent swap once their balances are readable on Fluent.

```tsx
import { FluentWidget, type FluentWidgetConfig, type FluentWidgetProps } from "@fluent.xyz/connect";

declare const config: FluentWidgetConfig;
declare const usdNrAddress: `0x${string}`;
declare function invalidateSubscriptionBalance(account: `0x${string}`, chainId: number): void;

const onBalancesChange: FluentWidgetProps["onBalancesChange"] = ({ account, chainId, changes }) => {
  if (changes.some(({ token }) => token.address?.toLowerCase() === usdNrAddress.toLowerCase())) {
    invalidateSubscriptionBalance(account.address, chainId);
  }
};

export function App() {
  return <FluentWidget config={config} onBalancesChange={onBalancesChange} />;
}
```

The callback receives the Widget account's address and kind, the chain id, and `changes`: the
successfully read Display tokens whose raw balances changed. Each entry has the token's public
metadata, its `raw` balance in base units as a `bigint`, and `previousRaw`, its last successfully
read balance. On the first successful read of a token for this account, `previousRaw` is `null`,
including when `raw` is zero. No event is sent for an unchanged balance. A failed or unconfigured
token read emits nothing and does not replace its last successful balance with zero.

Token identity is the chain and contract address; the native token has no address. Symbols are
display metadata and can be shared by different tokens. To subscribe to an Integrator token,
include it in the widget's `tokens` prop as usual. User tokens follow the person's User settings.
Adding a User token in the drawer starts observing it after the list reloads; removing it stops
its balance notifications once that reload succeeds. These updates apply to the service-backed
list and the browser-storage fallback without remounting the widget.

With a callback present, the widget reads balances on connect, after `refreshBalances()` and
confirmed Batch operations, and every ten seconds even with the drawer closed. Scheduled reads
pause while the page is hidden. A pending read does not emit after its Widget account or Network
has changed, and a new account or Network starts with no previous balances. Removing the callback
stops its observer. An App with no callback keeps the existing drawer-only balance schedule.
Disconnect emits no balance event; use the render context's `status` and `widget.account` to
clear the App's account-specific state.

This is a balance observation, not proof that a particular Deposit or Batch operation completed:
the payload carries no transaction hash or cause, several movements can appear as one net change,
and a net-zero movement emits nothing. Detection depends on successful RPC reads; ten seconds is
the polling interval, not a settlement or delivery deadline. Use the Batch operation's returned
result when the App needs its execution outcome. `refreshBalances()` requests a read; it does not
return its balances. Callback exceptions and rejected promises are reported through debug logging
when enabled and do not fail the widget.
