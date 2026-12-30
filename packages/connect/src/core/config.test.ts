import { createFluentFamiliesClient } from "@fluent.xyz/connect-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletClient } from "viem";

import { exchangeWalletAuthToken } from "./authToken";
import {
  createFluentConnectPrivyConfig,
  FluentWidgetConfigError,
  getFluentPrivyAppId,
  resolveFluentWidgetAuthMethods,
  resolveFluentWidgetConfig,
  type FluentWidgetConfig,
} from "./config";
import { createFluentSponsorshipRpcUrl } from "./zerodevPaymaster";

const APP_ID = "app_8908941315934a06b738c6804ce26132";
const PRIVY_CLIENT_ID = "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1";

describe("resolveFluentWidgetConfig", () => {
  it.each([undefined, "", "   "])(
    "keeps the current-page OAuth redirect when unset (%s)",
    (customOAuthRedirectUrl) => {
      const resolved = resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        customOAuthRedirectUrl,
      });
      expect(resolved.customOAuthRedirectUrl).toBeUndefined();
      expect(
        createFluentConnectPrivyConfig({
          customOAuthRedirectUrl: resolved.customOAuthRedirectUrl,
        }),
      ).not.toHaveProperty("customOAuthRedirectUrl");
    },
  );

  it("passes an exact HTTPS callback to Privy without changing its spelling", () => {
    const callback = "https://example.com/auth/ios/%63allback/";
    const resolved = resolveFluentWidgetConfig({
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet",
      customOAuthRedirectUrl: `  ${callback}  `,
    });
    const privy = createFluentConnectPrivyConfig({
      network: "mainnet",
      customOAuthRedirectUrl: resolved.customOAuthRedirectUrl,
    });
    expect(privy.customOAuthRedirectUrl).toBe(callback);
    expect(privy.defaultChain?.id).toBe(25363);
  });

  it.each([
    "not a URL",
    "/auth/callback",
    "//example.com/auth/callback",
    "https:example.com/auth/callback",
    "http://example.com/auth/callback",
    "capacitor://localhost",
    "xyz.example.app://callback",
    "javascript:alert(1)",
    "https://user:password@example.com/auth/callback",
    "https://example.com/auth/callback?next=/",
    "https://example.com/auth/callback?",
    "https://example.com/auth/callback#result",
    "https://example.com/auth/callback#",
  ])("rejects an unsupported OAuth callback (%s)", (customOAuthRedirectUrl) => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        customOAuthRedirectUrl,
      }),
    ).toThrow(/customOAuthRedirectUrl must be an absolute HTTPS URL/);
  });

  it("defaults to ETH and allows an explicit gas and reconnect policy", () => {
    const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
    const defaults = resolveFluentWidgetConfig(base);
    expect(defaults.gasPayment.defaultToken).toBe("ETH");
    expect(defaults.gasPayment.sponsorship).toBe("auto");
    expect(defaults.reconnectOnMount).toBeUndefined();
    const configured = resolveFluentWidgetConfig({
      ...base,
      gasPayment: { defaultToken: "usdnr", sponsorship: "never" },
      reconnectOnMount: true,
    });
    expect(configured.gasPayment.defaultToken).toBe("USDnr");
    expect(configured.gasPayment.sponsorship).toBe("never");
    expect(configured.reconnectOnMount).toBe(true);
    expect(() =>
      resolveFluentWidgetConfig({ ...base, gasPayment: { defaultToken: "UNKNOWN" } }),
    ).toThrow(FluentWidgetConfigError);
  });
  it("requires a non-empty appId from the host app", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: "   ",
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/appId is required/);
  });

  it("requires appId to be present at all", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      } as unknown as FluentWidgetConfig),
    ).toThrow(/appId is required/);
  });

  it("requires a non-empty privyClientId from the host app", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: "   ",
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/privyClientId is required/);
  });

  it("rejects a clientId option with a migration hint", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        clientId: "client-abc",
        appName: "Demo",
      } as unknown as FluentWidgetConfig),
    ).toThrow(/clientId was removed in 0\.2\.0/);
  });

  describe("the authMode key", () => {
    // The migration notice is warned once per page load, so each case takes a module of its
    // own: a flag left set by the case before it would hide the very thing being asserted.
    let resolve: typeof resolveFluentWidgetConfig;

    beforeEach(async () => {
      vi.resetModules();
      ({ resolveFluentWidgetConfig: resolve } = await import("./config"));
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("fails the typecheck when a config literal passes it", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      resolve({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        // @ts-expect-error authMode is not a member of FluentWidgetConfig.
        authMode: "direct",
      });
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('refuses authMode: "hosted" with the migration the App has to make', () => {
      expect(() =>
        resolve({
          appId: APP_ID,
          privyClientId: PRIVY_CLIENT_ID,
          network: "testnet",
          authMode: "hosted",
        } as unknown as FluentWidgetConfig),
      ).toThrow(
        /authMode.*hosted mode was removed in 0\.5\.0.*Delete the authMode key.*origin registered on the Privy app client behind privyClientId/s,
      );
    });

    it('accepts authMode: "direct", ignores it, and warns once however often it is resolved', () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
      const legacy = { ...base, authMode: "direct" } as unknown as FluentWidgetConfig;
      expect(resolve(legacy)).toEqual(resolve(base));

      // What a mount does: the same config resolved again by the widget's content and by its
      // own fluent instance, and once more under a config object React rebuilt.
      resolve(legacy);
      resolve({ ...legacy });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toMatch(/authMode was removed in 0\.5\.0/);
    });
  });

  describe("the network option", () => {
    // Which funds and which service a widget uses is the App's to say: with valid App
    // credentials, a missing or unknown network stops startup with a FluentWidgetConfigError
    // that names the option, and no environment variable stands in for it.
    const credentials = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID };

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    function rejection(config: Record<string, unknown>): unknown {
      try {
        resolveFluentWidgetConfig(config as unknown as FluentWidgetConfig);
      } catch (error) {
        return error;
      }
      throw new Error("resolveFluentWidgetConfig accepted the config");
    }

    it.each([
      { name: "omitted", config: { ...credentials }, env: false, code: "missing_option" },
      {
        name: "omitted, with a network environment variable set",
        config: { ...credentials },
        env: true,
        code: "missing_option",
      },
      {
        name: "null",
        config: { ...credentials, network: null },
        env: false,
        code: "missing_option",
      },
      {
        name: "an unknown value",
        config: { ...credentials, network: "prod" },
        env: false,
        code: "invalid_option",
      },
    ])("refuses a network that is $name", ({ config, env, code }) => {
      if (env) {
        vi.stubEnv("VITE_FLUENT_WIDGET_NETWORK", "testnet");
        vi.stubEnv("FLUENT_NETWORK", "testnet");
      }
      const error = rejection(config);
      expect(error).toBeInstanceOf(FluentWidgetConfigError);
      expect((error as FluentWidgetConfigError).code).toBe(code);
      expect((error as FluentWidgetConfigError).message).toMatch(/^FluentWidgetConfig\.network /);
    });
  });

  it("rejects a partnerId option by name, before complaining that appId is missing", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        partnerId: "partner_8908941315934a06b738c6804ce26132",
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      } as unknown as FluentWidgetConfig),
    ).toThrow(/partnerId was renamed to appId in 0\.3\.0/);
  });

  it("rejects a Privy client id passed as the appId", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: PRIVY_CLIENT_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/Privy app client, not an app id/);
  });

  it("rejects a partner_… id, which the service does not know", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: "partner_8908941315934a06b738c6804ce26132",
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(
      /"partner_8908941315934a06b738c6804ce26132" is not an app id.*app_<32 hex>.*Fluent Dashboard/,
    );
  });

  it.each([
    ["short hex", "app_8908941315934a06b738c6804ce2613"],
    ["long hex", "app_8908941315934a06b738c6804ce261320"],
    ["uppercase hex", "app_8908941315934A06B738C6804CE26132"],
    ["non-hex", "app_zz08941315934a06b738c6804ce26132"],
    ["missing underscore", "app8908941315934a06b738c6804ce26132"],
  ])("rejects a malformed app id (%s)", (_label, appId) => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/is not an app id/);
  });

  it("rejects a privyClientId that is not a client-… value", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: "clientWY6-typo",
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/does not look like a Privy app client/);
  });

  it("rejects an app id passed as the privyClientId", () => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: APP_ID,
        network: "testnet",
        appName: "Demo",
      }),
    ).toThrow(/Swap the two/);
  });

  it("defaults passportSubsidies to false and accepts an explicit boolean", () => {
    const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
    expect(resolveFluentWidgetConfig(base).passportSubsidies).toBe(false);
    expect(resolveFluentWidgetConfig({ ...base, passportSubsidies: true }).passportSubsidies).toBe(
      true,
    );
    expect(resolveFluentWidgetConfig({ ...base, passportSubsidies: false }).passportSubsidies).toBe(
      false,
    );
  });

  describe("passportTestnetSafe", () => {
    const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
    const proxy = "0x1234567890123456789012345678901234567890";

    it("keeps funding and reimbursement off by default and enables funding independently", () => {
      expect(resolveFluentWidgetConfig(base).passportTestnetSafe).toBeUndefined();
      expect(resolveFluentWidgetConfig({ ...base, passportTestnetSafe: proxy })).toMatchObject({
        passportSubsidies: false,
        passportTestnetSafe: proxy,
      });
    });

    it.each([
      null,
      1,
      {},
      "",
      "0x1234",
      "0x0000000000000000000000000000000000000000",
      "0x3333333333333333333333333333333333333333",
      "0x41675C099F32341bf84BFc5382aF534df5C7461a",
      "0x29fcb43b46531bca003ddc8fcb67ffe91900c762",
      "0x4e1dcf7ad4e460cfd30791ccc4f9c8a4f820ec67",
    ])("refuses a value that cannot be the funded Safe proxy (%j)", (passportTestnetSafe) => {
      // JavaScript Apps can supply values outside the declared Address type.
      const config = { ...base, passportTestnetSafe } as FluentWidgetConfig;
      expect(() => resolveFluentWidgetConfig(config)).toThrow(/passportTestnetSafe/);
    });

    it.each([
      { network: "mainnet" as const },
      { passportSubsidies: true },
      { passportSubsidies: false },
    ])("refuses the funded pin with %j", (options) => {
      expect(() =>
        resolveFluentWidgetConfig({ ...base, ...options, passportTestnetSafe: proxy }),
      ).toThrow(/passportTestnetSafe/);
    });
  });

  it.each([null, "true", 1, {}, []])(
    "rejects a passportSubsidies value that is not a boolean (%s)",
    (passportSubsidies) => {
      let error: unknown;
      try {
        resolveFluentWidgetConfig({
          appId: APP_ID,
          privyClientId: PRIVY_CLIENT_ID,
          network: "testnet",
          passportSubsidies,
        } as unknown as FluentWidgetConfig);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(FluentWidgetConfigError);
      expect((error as FluentWidgetConfigError).code).toBe("invalid_option");
      expect((error as FluentWidgetConfigError).message).toBe(
        "FluentWidgetConfig.passportSubsidies must be a boolean",
      );
    },
  );

  it("resolves the appId, privyClientId and network it is given", () => {
    const resolved = resolveFluentWidgetConfig({
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet",
      appName: "Demo",
    });
    expect(resolved.appId).toBe(APP_ID);
    expect(resolved.privyClientId).toBe(PRIVY_CLIENT_ID);
    expect(resolved.network).toBe("testnet");
  });

  it("trims whitespace around the ids before asserting their shape", () => {
    const resolved = resolveFluentWidgetConfig({
      appId: `  ${APP_ID}  `,
      privyClientId: ` ${PRIVY_CLIENT_ID} `,
      network: "testnet",
      appName: "Demo",
    });
    expect(resolved.appId).toBe(APP_ID);
    expect(resolved.privyClientId).toBe(PRIVY_CLIENT_ID);
  });

  it("defaults the Auth token cache margin to 30 seconds and accepts an override", () => {
    const base = {
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet" as const,
      appName: "Demo",
    };
    expect(resolveFluentWidgetConfig(base).authTokenRenewalOffsetSeconds).toBe(30);
    expect(
      resolveFluentWidgetConfig({ ...base, authTokenRenewalOffsetSeconds: 0 })
        .authTokenRenewalOffsetSeconds,
    ).toBe(0);
  });

  it("preserves the default silent restore policy and both explicit overrides", () => {
    const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
    expect(resolveFluentWidgetConfig(base).reconnectOnMount).toBeUndefined();
    expect(resolveFluentWidgetConfig({ ...base, reconnectOnMount: false }).reconnectOnMount).toBe(
      false,
    );
    expect(resolveFluentWidgetConfig({ ...base, reconnectOnMount: true }).reconnectOnMount).toBe(
      true,
    );
  });

  it("keeps the reputation tab on unless the host opts out", () => {
    const base = {
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet" as const,
      appName: "Demo",
    };
    expect(resolveFluentWidgetConfig(base).reputationEnabled).toBe(true);
    expect(resolveFluentWidgetConfig({ ...base, reputationEnabled: false }).reputationEnabled).toBe(
      false,
    );
  });

  it("offers Google and email unless the host picks a set, and a passkey only when named", () => {
    const base = {
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet" as const,
    };
    expect(resolveFluentWidgetConfig(base).authMethods).toEqual(["google", "email"]);
    // The host's order is the dialog's order, and a repeat buys no second button.
    expect(
      resolveFluentWidgetConfig({ ...base, enabledAuthMethods: ["passkey", "google", "passkey"] })
        .authMethods,
    ).toEqual(["passkey", "google"]);
    // X is never in this list, so an empty one leaves it as the only Fluent method.
    expect(resolveFluentWidgetConfig({ ...base, enabledAuthMethods: [] }).authMethods).toEqual([]);
    // Values from an untyped host config are dropped rather than drawn as a dead button.
    expect(resolveFluentWidgetAuthMethods(["twitter", "email"] as unknown as ["email"])).toEqual([
      "email",
    ]);
  });

  it("leaves Quick sign unscoped unless the host whitelists addresses", () => {
    const base = { appId: APP_ID, privyClientId: PRIVY_CLIENT_ID, network: "testnet" as const };
    expect(resolveFluentWidgetConfig(base).quickSign.whitelistAddresses).toBeUndefined();
    // Lowercased and deduplicated, so execution compares targets without caring how the
    // host spelled them or how many times one was named.
    expect(
      resolveFluentWidgetConfig({
        ...base,
        quickSign: {
          whitelistAddresses: [
            "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E",
            " 0x83fed707a8dddc2535ae591cf19fb6c91d542d8e ",
            "0xF01977020BA70FD4D36077C830037CD30400F436",
          ],
        },
      }).quickSign.whitelistAddresses,
    ).toEqual([
      "0x83fed707a8dddc2535ae591cf19fb6c91d542d8e",
      "0xf01977020ba70fd4d36077c830037cd30400f436",
    ]);
    // An empty list is honoured: Quick sign then silences nothing, which is different
    // from the unset case that covers every address.
    expect(
      resolveFluentWidgetConfig({ ...base, quickSign: { whitelistAddresses: [] } }).quickSign
        .whitelistAddresses,
    ).toEqual([]);
  });

  it.each([
    ["not an address", "deposit-contract"],
    ["short hex", "0x83fed707a8dddc2535ae591cf19fb6c91d542d8"],
    ["missing prefix", "83fed707a8dddc2535ae591cf19fb6c91d542d8e"],
    ["non-hex", "0xzz08941315934a06b738c6804ce2613283fed707"],
  ])("rejects a malformed Quick sign whitelist entry (%s)", (_label, entry) => {
    expect(() =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "testnet",
        quickSign: { whitelistAddresses: [entry] },
      }),
    ).toThrow(/quickSign\.whitelistAddresses contains .*not an address/);
  });

  it("resolves the account avatar to the Fluent mark unless the host overrides it", () => {
    const base = {
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet" as const,
      appName: "Demo",
    };
    expect(resolveFluentWidgetConfig(base).avatar).toEqual({
      defaultLogoUrl: undefined,
      forceDefault: false,
    });
    expect(
      resolveFluentWidgetConfig({
        ...base,
        avatar: { defaultLogoUrl: "  /brand/logo.svg  ", forceDefault: true },
      }).avatar,
    ).toEqual({ defaultLogoUrl: "/brand/logo.svg", forceDefault: true });
    // A blank string is a host passing an unset value through, not a request for
    // a blank avatar — it has to land back on the Fluent mark.
    expect(
      resolveFluentWidgetConfig({ ...base, avatar: { defaultLogoUrl: "   " } }).avatar
        .defaultLogoUrl,
    ).toBeUndefined();
  });
});

describe("resolveFluentWidgetConfig execution", () => {
  const base = {
    appId: APP_ID,
    privyClientId: PRIVY_CLIENT_ID,
    network: "testnet",
  } satisfies FluentWidgetConfig;

  it("reads a send's fees and receipt from the chain, and signs without a chain check", () => {
    // The defaults are the fast path on both networks: each source falls back to ZeroDev
    // inside the send that needed it, so there is nothing for a host to opt into.
    expect(resolveFluentWidgetConfig(base).execution).toEqual({
      feeSource: "chain",
      receiptSource: "chain",
      chainCheckBeforeSign: false,
    });
  });

  it.each(["chain", "bundler"] as const)("keeps the host's feeSource %s", (feeSource) => {
    expect(
      resolveFluentWidgetConfig({ ...base, execution: { feeSource } }).execution.feeSource,
    ).toBe(feeSource);
  });

  it.each(["chain", "bundler"] as const)("keeps the host's receiptSource %s", (receiptSource) => {
    expect(
      resolveFluentWidgetConfig({ ...base, execution: { receiptSource } }).execution.receiptSource,
    ).toBe(receiptSource);
  });

  it.each([true, false])("keeps the host's chainCheckBeforeSign (%s)", (chainCheckBeforeSign) => {
    expect(
      resolveFluentWidgetConfig({ ...base, execution: { chainCheckBeforeSign } }).execution
        .chainCheckBeforeSign,
    ).toBe(chainCheckBeforeSign);
  });

  it("defaults the fields a partial execution leaves out", () => {
    expect(
      resolveFluentWidgetConfig({ ...base, execution: { feeSource: "bundler" } }).execution,
    ).toEqual({
      feeSource: "bundler",
      receiptSource: "chain",
      chainCheckBeforeSign: false,
    });
  });

  it("refuses a feeSource that is neither the chain nor the bundler", () => {
    const refused = () =>
      resolveFluentWidgetConfig({
        ...base,
        // A host's own value, which TypeScript would have caught and JavaScript would not.
        execution: { feeSource: "zerodev" as "bundler" },
      });
    expect(refused).toThrow(FluentWidgetConfigError);
    expect(refused).toThrow(/FluentWidgetConfig\.execution\.feeSource/);
    expect(refused).toThrow(/"chain" or "bundler"/);
  });

  it("refuses a receiptSource that is neither the chain nor the bundler", () => {
    const refused = () =>
      resolveFluentWidgetConfig({
        ...base,
        execution: { receiptSource: "logs" as "chain" },
      });
    expect(refused).toThrow(FluentWidgetConfigError);
    expect(refused).toThrow(/FluentWidgetConfig\.execution\.receiptSource/);
  });

  it("refuses a chainCheckBeforeSign that is not a boolean", () => {
    const refused = () =>
      resolveFluentWidgetConfig({
        ...base,
        execution: { chainCheckBeforeSign: "true" as unknown as boolean },
      });
    expect(refused).toThrow(FluentWidgetConfigError);
    expect(refused).toThrow(/FluentWidgetConfig\.execution\.chainCheckBeforeSign/);
  });

  it.each([
    ["feeSource", "invalid_fee_source"],
    ["receiptSource", "invalid_receipt_source"],
    ["chainCheckBeforeSign", "invalid_chain_check_before_sign"],
  ] as const)("names %s when its value cannot be serialized", (field, code) => {
    let caught: unknown;
    try {
      // A bigint is the value `JSON.stringify` raises a `TypeError` on, and a host that builds
      // its config in JavaScript can pass one: it must still read the public error.
      resolveFluentWidgetConfig({
        ...base,
        execution: { [field]: 1n },
      } as unknown as FluentWidgetConfig);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(FluentWidgetConfigError);
    expect((caught as FluentWidgetConfigError).code).toBe(code);
    expect((caught as FluentWidgetConfigError).message).toContain(
      `FluentWidgetConfig.execution.${field}`,
    );
  });

  it("gives a host a code to branch on rather than a message to match", () => {
    const codes = (
      [
        [{ feeSource: "zerodev" as "bundler" }, "invalid_fee_source"],
        [{ receiptSource: "logs" as "chain" }, "invalid_receipt_source"],
        [{ chainCheckBeforeSign: 1 as unknown as boolean }, "invalid_chain_check_before_sign"],
      ] as const
    ).map(([execution, expected]) => {
      try {
        resolveFluentWidgetConfig({ ...base, execution });
        return "no error";
      } catch (error) {
        expect(error).toBeInstanceOf(FluentWidgetConfigError);
        expect((error as FluentWidgetConfigError).name).toBe("FluentWidgetConfigError");
        return [(error as FluentWidgetConfigError).code, expected];
      }
    });
    expect(codes).toEqual([
      ["invalid_fee_source", "invalid_fee_source"],
      ["invalid_receipt_source", "invalid_receipt_source"],
      ["invalid_chain_check_before_sign", "invalid_chain_check_before_sign"],
    ]);
  });
});

describe("createFluentConnectPrivyConfig", () => {
  it("leaves WalletConnect to Reown", () => {
    const config = createFluentConnectPrivyConfig({ network: "testnet" });
    // Privy builds a WalletConnect Core on every mount and never tears it down.
    // Reown builds one per page; one owner is what keeps the count from growing.
    expect(config.externalWallets?.walletConnect?.enabled).toBe(false);
    // Nor does Privy's own modal list WalletConnect, which Privy does not serve here.
    expect(config.appearance?.walletList).not.toContain("wallet_connect");
  });

  it("holds nothing a person can change, so Privy never needs rebuilding", () => {
    // Privy reads this once per mount. `showWalletUIs` in particular is a
    // constant: Quick sign reaches signing through each call's `uiOptions`
    // instead, which is what lets the provider stay up across a toggle.
    expect(
      createFluentConnectPrivyConfig({ network: "testnet" }).embeddedWallets?.showWalletUIs,
    ).toBe(false);
    expect(
      createFluentConnectPrivyConfig({ network: "mainnet" }).embeddedWallets?.showWalletUIs,
    ).toBe(false);
  });
});

describe("the endpoints a network derives", () => {
  it("sends every mainnet call to the production service under one base path", () => {
    const mainnet = resolveFluentWidgetConfig({
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "mainnet",
    });

    expect(mainnet.publicApiUrl).toBe("https://api.fluent.xyz/connect/v1");
    expect(mainnet.sponsorshipUrl).toBe("https://api.fluent.xyz/connect/v1");
    expect(mainnet.analyticsHost).toBe("https://api.fluent.xyz/connect/v1/ingest");
    expect(mainnet.orderDepositUrl).toBe("https://portal.fluent.xyz/api/m0");
  });

  it("leaves testnet on the dev service", () => {
    const testnet = resolveFluentWidgetConfig({
      appId: APP_ID,
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet",
    });

    expect(testnet.publicApiUrl).toBe("https://api.fluent-connect.dev.gblend.xyz/api/v1");
    expect(testnet.sponsorshipUrl).toBe("https://sponsorship.fluent-connect.dev.gblend.xyz");
    expect(testnet.analyticsHost).toBe("https://api.fluent-connect.dev.gblend.xyz/ingest");
    // Sepolia has no USDC origin, so testnet has nothing an Order deposit could carry.
    expect(testnet.orderDepositUrl).toBe("");
  });

  it("lets a host point sponsorship at its own bench", () => {
    expect(
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "mainnet",
        sponsorshipUrl: "https://sponsorship.bench.example",
      }).sponsorshipUrl,
    ).toBe("https://sponsorship.bench.example");
  });

  it("lets a host point Order deposits at its own bench, without the trailing slash", () => {
    expect(
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "mainnet",
        orderDepositUrl: " http://localhost:8787/m0/ ",
      }).orderDepositUrl,
    ).toBe("http://localhost:8787/m0");
  });

  it("turns Order deposits off when a host passes an empty orderDepositUrl", () => {
    expect(
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "mainnet",
        orderDepositUrl: "",
      }).orderDepositUrl,
    ).toBe("");
  });

  it.each([
    ["a relative path", "/api/m0"],
    ["a scheme no request can use", "ftp://orders.example/m0"],
    ["a URL with a query", "https://orders.example/m0?key=1"],
    ["a number", 42],
  ])("refuses %s as orderDepositUrl, naming the option", (_, orderDepositUrl) => {
    const resolve = () =>
      resolveFluentWidgetConfig({
        appId: APP_ID,
        privyClientId: PRIVY_CLIENT_ID,
        network: "mainnet",
        // A JavaScript host is not held to the type, which is what the number stands for.
        orderDepositUrl: orderDepositUrl as string,
      });

    expect(resolve).toThrow(FluentWidgetConfigError);
    expect(resolve).toThrow(/^FluentWidgetConfig\.orderDepositUrl /);
  });
});

describe("the Privy app a network signs in through", () => {
  it("signs a mainnet widget in through the production Privy app", () => {
    expect(getFluentPrivyAppId("mainnet")).toBe("cmig3bvhd005hkz0c2q8vdg3s");
  });

  it("keeps a testnet widget on the dev Privy app", () => {
    expect(getFluentPrivyAppId("testnet")).toBe("cmi7li7v901yojv0dmtfuf0v4");
  });

  it("uses a different Privy app for each network", () => {
    expect(getFluentPrivyAppId("mainnet")).not.toBe(getFluentPrivyAppId("testnet"));
  });
});

/**
 * The requests a `mainnet` widget actually sends, each built by the function that composes it
 * from the resolved config. The URLs are whole strings on purpose: the hosts compiled into a
 * published version cannot be recalled.
 *
 * Fakes: `fetch`, wherever a request is really sent. The paymaster URL is a pure composition
 * and sends nothing.
 */
describe("the requests a mainnet widget sends", () => {
  const MAINNET = resolveFluentWidgetConfig({
    appId: APP_ID,
    privyClientId: PRIVY_CLIENT_ID,
    network: "mainnet",
  });
  const ADDRESS = "0x1111111111111111111111111111111111111111" as const;
  const ORIGIN = "https://app.example";

  function jsonResponse(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the production service for a sign-in challenge", async () => {
    const challenge = {
      nonce: "0xn1",
      typedData: {
        domain: { name: "Fluent Connect Login", version: "1", chainId: 25363 },
        primaryType: "FluentLogin",
        types: { FluentLogin: [{ name: "account", type: "address" }] },
        message: { account: ADDRESS, appId: APP_ID, origin: ORIGIN, nonce: "0xn1" },
      },
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(challenge))
      .mockResolvedValueOnce(jsonResponse({ token: "jwt" }));
    vi.stubGlobal("fetch", fetch);

    await exchangeWalletAuthToken({
      publicApiUrl: MAINNET.publicApiUrl,
      appId: APP_ID,
      address: ADDRESS,
      // The wallet boundary is on mainnet and authorizes this App's account.
      walletClient: {
        getChainId: async () => 25363,
        getAddresses: async () => [ADDRESS],
        signTypedData: vi.fn(async () => "0xsig"),
      } as unknown as WalletClient,
      origin: ORIGIN,
    });

    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.fluent.xyz/connect/v1/auth/challenge");
    expect((fetch.mock.calls[0]![1] as RequestInit).method).toBe("POST");
  });

  it("names its App in the production paymaster path", () => {
    expect(
      createFluentSponsorshipRpcUrl({ sponsorshipUrl: MAINNET.sponsorshipUrl, appId: APP_ID }),
    ).toBe(`https://api.fluent.xyz/connect/v1/paymaster/${APP_ID}`);
  });

  it("reads the Families of a signed-in user from the production service", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ families: {} }),
    );

    await createFluentFamiliesClient({
      baseUrl: MAINNET.publicApiUrl,
      fetch,
    }).getFamilies("did:privy:abc123");

    expect(fetch.mock.calls[0]?.[0]).toBe(
      "https://api.fluent.xyz/connect/v1/profile/families/?privy_id=did%3Aprivy%3Aabc123",
    );
  });
});

describe("the session key opt-in URLs", () => {
  const optIn = (urls: { redirectUri?: string; walletLoginUrl?: string }) =>
    resolveFluentWidgetConfig({
      appId: APP_ID,
      network: "testnet",
      sessionKeys: true,
      redirectUri: "https://app.example/",
      walletLoginUrl: "https://wallet.example/login",
      ...urls,
    }).sessionKeys;

  it.each(["redirectUri", "walletLoginUrl"] as const)(
    "keeps an HTTPS %s exactly as written",
    (option) => {
      const url =
        option === "redirectUri"
          ? "https://App.example/Back/%63b"
          : "https://wallet.example/login?x=1";
      expect(optIn({ [option]: `  ${url}  ` })?.[option]).toBe(url);
    },
  );

  it.each([
    ["redirectUri", "http://localhost:5173/"],
    ["redirectUri", "http://127.0.0.1:4173/callback"],
    ["redirectUri", "http://[::1]:3000/"],
    ["walletLoginUrl", "http://localhost:8080/login"],
    ["walletLoginUrl", "http://127.0.0.1/login"],
    ["walletLoginUrl", "http://[::1]/login"],
  ] as const)("accepts a plain-http %s on a loopback host (%s)", (option, url) => {
    expect(optIn({ [option]: url })?.[option]).toBe(url);
  });

  it.each([
    ["redirectUri", "http://app.example/"],
    ["redirectUri", "http://localhost.evil.example/"],
    ["redirectUri", "http://evil.localhost/"],
    ["redirectUri", "http://192.168.1.10/"],
    ["walletLoginUrl", "http://wallet.example/login"],
    ["walletLoginUrl", "http://localhost.evil.example/login"],
    ["walletLoginUrl", "http://10.0.0.1/login"],
  ] as const)("rejects a plain-http %s off the loopback (%s)", (option, url) => {
    expect(() => optIn({ [option]: url })).toThrow(
      expect.objectContaining({
        name: "FluentWidgetConfigError",
        code: "invalid_option",
        message: expect.stringContaining(option),
      }),
    );
  });

  it.each([
    ["redirectUri", "http://localhost:5173/?next=1"],
    ["redirectUri", "http://localhost:5173/#done"],
    ["redirectUri", "http://user:pass@localhost:5173/"],
    ["walletLoginUrl", "http://localhost:8080/login#x"],
    ["walletLoginUrl", "http://user@127.0.0.1/login"],
  ] as const)(
    "still rejects a loopback %s with a query, fragment or credentials (%s)",
    (option, url) => {
      expect(() => optIn({ [option]: url })).toThrow(
        expect.objectContaining({ name: "FluentWidgetConfigError", code: "invalid_option" }),
      );
    },
  );
});

describe("the consentAtLogin option", () => {
  const resolve = (change: Record<string, unknown>) =>
    resolveFluentWidgetConfig({
      appId: APP_ID,
      // Read with sessionKeys off, so a refusal names the option under test and no other.
      privyClientId: PRIVY_CLIENT_ID,
      network: "testnet",
      sessionKeys: true,
      redirectUri: "https://app.example/",
      walletLoginUrl: "https://wallet.example/login",
      ...change,
    } as FluentWidgetConfig);

  it.each([
    ["true", { consentAtLogin: true }, true],
    ["false", { consentAtLogin: false }, false],
    ["unset", {}, false],
  ] as const)("resolves %s beside sessionKeys to %s", (_name, change, expected) => {
    expect(resolve(change).sessionKeys?.consentAtLogin).toBe(expected);
  });

  it.each([true, false])(
    "refuses a value that is not a boolean as a non-boolean sessionKeys is refused, sessionKeys %s",
    (sessionKeys) => {
      const sessionKeysRefusal = (() => {
        try {
          resolve({ sessionKeys: "yes" });
        } catch (error) {
          return error;
        }
      })();
      for (const value of ["true", 1, null, {}]) {
        expect(() => resolve({ sessionKeys, consentAtLogin: value })).toThrow(
          expect.objectContaining({
            name: (sessionKeysRefusal as Error).name,
            code: (sessionKeysRefusal as { code: string }).code,
            message: expect.stringContaining("consentAtLogin"),
          }),
        );
      }
    },
  );
});
