/**
 * @vitest-environment jsdom
 *
 * The render context's `renderBridge(onClose)` hands an App the drawer's Bridge page as an element
 * of its own, so a Deposit can be made from the App's modal without the account drawer opening.
 *
 * Fakes:
 * - Privy 2.25.0, ZeroDev 5.5.10, ECDSA validator 5.4.9 and AppKit 1.8.20 via test/fakes/fluentId.
 * - fetch for the App session, prices and Passport API.
 * - @wagmi/core@2.22.1 mock connector and viem@2.52.0 JSON-RPC reads for the recipient and fee.
 * - Web Locks availability for preview. No operation is accepted.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numberToHex } from "viem";
import { useConfig, type Config } from "wagmi";
import { connect, disconnect } from "wagmi/actions";
import { mock } from "wagmi/connectors";

import { boundary, resetBoundary, stubNetwork, SMART_ACCOUNT } from "../../test/fakes/fluentId";
import { rainbowKitResizeSettled } from "../../test/rainbowKitResize";
import { getFluentBridgeRoute } from "../bridge/route";
import type { FluentWidgetConfig } from "../core/config";

// The whole widget mounts per case; under the full parallel suite that can pass Vitest's 5 s
// default, so cases here get 30 s, as the other end-to-end widget tests give theirs.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (original) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await original()),
);
vi.mock("@zerodev/ecdsa-validator", async (original) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await original()),
);
vi.mock("@reown/appkit/react", async () =>
  (await import("../../test/fakes/fluentId")).reownAppKitModule(),
);

const { FluentWidget } = await import("./FluentWidget");

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
};

let config: Config | undefined;

function RecipientWallet() {
  config = useConfig();
  return null;
}

beforeEach(() => {
  resetBoundary({ signedIn: false });
  stubNetwork();
});

afterEach(async () => {
  cleanup();
  if (config) await disconnect(config);
  config = undefined;
  localStorage.clear();
  sessionStorage.clear();
  Reflect.deleteProperty(navigator, "locks");
  vi.unstubAllGlobals();
});

afterAll(rainbowKitResizeSettled);

describe("renderBridge in the render context", () => {
  it("uses the authenticated Fluent ID for funded ETH coverage and skips reimbursement if unavailable", async () => {
    resetBoundary({ quickSign: true });
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request: vi.fn() } });
    const route = getFluentBridgeRoute("testnet");
    if (!route) throw new Error("Missing testnet route");
    const recipient = "0x1122334455667788990011223344556677889900";
    const network = fetch;
    const passport = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(null, { status: 404 }),
    );
    vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("/passport/subsidies/")) return passport(String(url), init);
      const rpc = JSON.parse(String(init?.body ?? "null"));
      if (
        rpc?.method === "eth_getCode" ||
        rpc?.method === "eth_getBalance" ||
        rpc?.method === "eth_call"
      ) {
        const result =
          rpc.method === "eth_getCode"
            ? "0x"
            : rpc.method === "eth_getBalance"
              ? numberToHex(10n ** 18n)
              : numberToHex(115425200000n, { size: 32 });
        return Promise.resolve(Response.json({ jsonrpc: "2.0", id: rpc.id, result }));
      }
      return network(url, init);
    });
    render(
      <FluentWidget
        config={{ ...CONFIG, passportTestnetSafe: "0x1234567890123456789012345678901234567890" }}
        mode="page"
        connectButton={false}
        renderPage={({ renderBridge, widget }) =>
          widget.account.executionReady && (
            <>
              <RecipientWallet />
              {renderBridge(() => {})}
            </>
          )
        }
      />,
    );
    const withdraw = await screen.findByRole("button", { name: "Withdraw" });
    await act(async () => {
      if (!config) throw new Error("Missing wagmi config");
      await connect(config, {
        connector: mock({ accounts: [recipient] }),
        chainId: route.source.id,
      });
    });
    fireEvent.click(withdraw);
    fireEvent.change(await screen.findByLabelText("Amount to withdraw in ETH"), {
      target: { value: "0.001" },
    });
    await screen.findByText("Withdraw at full fee");
    expect(passport).toHaveBeenCalledOnce();
    const [url, init] = passport.mock.calls[0] ?? [];
    expect(url).toMatch(/\/passport\/subsidies\/execution\/quote$/);
    expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer fluent\.token\./);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      sender: SMART_ACCOUNT,
      recipient,
      source_chain_id: 20994,
      destination_chain_id: 11155111,
    });
    expect(boundary.requests.some((r) => r.endpoint === "sponsorship")).toBe(false);
    expect(boundary.promptSignatures).toBe(0);
  });

  it("renders the Bridge page inside the App's own element", async () => {
    render(
      <FluentWidget
        config={{ ...CONFIG, passportSubsidies: true }}
        mode="page"
        connectButton={false}
        renderPage={({ renderBridge }) => (
          <div data-testid="app-modal">{renderBridge(() => {})}</div>
        )}
      />,
    );

    // The page's first state with nobody connected: its amount card and the way to connect the
    // External wallet that pays, drawn where the App put them.
    const modal = screen.getByTestId("app-modal");
    const connect = await within(modal).findByRole("button", { name: "Connect a wallet" });
    expect(within(modal).getByLabelText("Amount to deposit in ETH")).toBeTruthy();
    // The page carries the widget's style scope itself: the App's element is outside it, and
    // the package's layout rules and theme colours hold under `.fluent-root` alone.
    const scope = connect.closest(".fluent-root.dark");
    expect(scope).not.toBeNull();
    expect(modal.contains(scope)).toBe(true);
    // The account drawer stays closed: the App, not the drawer, holds the page.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(modal).queryByText("Passport subsidy")).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/passport/"))).toBe(
      false,
    );
  });
});
