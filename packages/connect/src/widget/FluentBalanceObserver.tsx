import { fluentTokenIdentity } from "@fluent.xyz/connect-sdk";
import { useEffect, useRef } from "react";
import type { Address } from "viem";
import { debugWarn } from "../core/debugLogger";
import type { FluentTokenDefinition } from "../core/tokenDefinition";
import type { UserTokenStore } from "../core/userTokens";
import {
  FLUENT_BALANCE_POLL_INTERVAL_MS,
  useFluentTokenBalances,
} from "../hooks/useFluentTokenBalances";
import type { FluentWidgetProps } from "./FluentWidget";
import type { FluentAccountType } from "./batchOperation";
import { useFluentWidgetNetwork } from "./widgetNetworkContext";

type Callback = NonNullable<FluentWidgetProps["onBalancesChange"]>;
type Change = Parameters<Callback>[0]["changes"][number];

/** Observes balances independently of the drawer, for an App that subscribes to changes. */
export function FluentBalanceObserver({
  address,
  accountType,
  tokens,
  userTokenStore,
  revisionCounter,
  onBalancesChange,
}: {
  address: Address;
  accountType: FluentAccountType;
  tokens?: readonly FluentTokenDefinition[];
  userTokenStore?: UserTokenStore;
  revisionCounter: number;
  onBalancesChange: Callback;
}) {
  const { chain } = useFluentWidgetNetwork();
  const callback = useRef(onBalancesChange);
  callback.current = onBalancesChange;
  const previous = useRef(new Map<string, bigint>());
  const { balances } = useFluentTokenBalances({
    accountAddress: address,
    tokens,
    userTokenStore,
    revisionCounter,
    pollIntervalMs: FLUENT_BALANCE_POLL_INTERVAL_MS,
  });

  useEffect(() => {
    const changes: Change[] = [];
    for (const balance of balances) {
      if (balance.status !== "ready" || balance.raw === null) continue;
      const identity = fluentTokenIdentity(balance);
      const previousRaw = previous.current.get(identity) ?? null;
      if (balance.raw === previousRaw) continue;
      previous.current.set(identity, balance.raw);
      // Copy the public fields: Display tokens can also hold internal gas-payment metadata.
      changes.push({
        token: {
          chainId: balance.chainId,
          ...(balance.address !== undefined && { address: balance.address }),
          name: balance.name,
          symbol: balance.symbol,
          decimals: balance.decimals,
          ...(balance.logoURI !== undefined && { logoURI: balance.logoURI }),
        },
        raw: balance.raw,
        previousRaw,
      });
    }
    if (!changes.length) return;
    try {
      void Promise.resolve(
        callback.current({ account: { address, type: accountType }, chainId: chain.id, changes }),
      ).catch((error) => debugWarn("onBalancesChange callback failed", error));
    } catch (error) {
      debugWarn("onBalancesChange callback failed", error);
    }
  }, [balances, address, accountType, chain.id]);

  return null;
}
