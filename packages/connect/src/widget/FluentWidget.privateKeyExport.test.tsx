/**
 * @vitest-environment jsdom
 *
 * The widget, end to end, for a person signed in to a Fluent ID: which Signer the Private key
 * page exports and names in the Recovery data, and when the Settings screen's Export private key
 * row is offered. `zerodevSession.ts`, `reownAppKit.tsx` and every other module of this
 * repository run for real.
 *
 * Fakes, and nothing else (`test/fakes/fluentId.ts` says what each mirrors and how):
 * - `@privy-io/react-auth` 2.25.0: the signed-in user and its Signer, with the Signer among the
 *   user's linked accounts or left out of them, and `exportWallet` recorded;
 * - `@zerodev/sdk` 5.5.10 `createKernelAccount` and `@zerodev/ecdsa-validator` 5.4.9
 *   `signerToEcdsaValidator`: the smart account at `SMART_ACCOUNT`, signing through its Signer;
 * - `@reown/appkit/react` 1.8.20 `createAppKit` and `useAppKit`, the External wallet modal;
 * - `fetch`: the widget chain, the ZeroDev bundler, the sponsorship paymaster and
 *   fluent-connect-service.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SIGNER,
  SMART_ACCOUNT,
  boundary,
  resetBoundary,
  stubNetwork,
} from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import { resetAuthTokenSessions } from "./hooks/useAuthToken";

// The whole widget mounts per case, as in the other end-to-end widget tests.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("@privy-io/react-auth", async () =>
  (await import("../../test/fakes/fluentId")).privyModule(),
);
vi.mock("@zerodev/sdk", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevSdkModule(await importOriginal()),
);
vi.mock("@zerodev/ecdsa-validator", async (importOriginal) =>
  (await import("../../test/fakes/fluentId")).zerodevValidatorModule(await importOriginal()),
);
vi.mock("@reown/appkit/react", async () =>
  (await import("../../test/fakes/fluentId")).reownAppKitModule(),
);

const { FluentWidget } = await import("./FluentWidget");

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
  disableAnalytics: true,
};

/**
 * The drawer, the account menu, then Settings: the way a person reaches it, once the widget has
 * completed Direct login on mount and shows the Fluent ID on its button.
 */
async function openSettingsScreen() {
  fireEvent.click(
    await waitFor(() => screen.getByRole("button", { name: /0x092A/ }), { timeout: 15_000 }),
  );
  fireEvent.click(await waitFor(() => screen.getByLabelText("Account actions")));
  const settings = await waitFor(() => screen.getByRole("option", { name: "Settings" }));
  fireEvent.pointerDown(settings, { pointerType: "mouse", button: 0 });
  fireEvent.pointerUp(settings, { pointerType: "mouse", button: 0 });
  fireEvent.click(settings);
  await waitFor(() => expect(screen.getByText("Preferences")).toBeTruthy());
}

beforeEach(() => {
  resetBoundary({ signerLinked: true });
  resetAuthTokenSessions();
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubNetwork();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("FluentWidget: Export private key in Settings", () => {
  it("asks Privy to export the Fluent ID's Signer once the warning is acknowledged", async () => {
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();

    fireEvent.click(await waitFor(() => screen.getByText("Export private key")));
    await waitFor(() => expect(screen.getByText("Private key")).toBeTruthy());
    expect(boundary.walletExports).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /i understand and want to see/i }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(boundary.walletExports).toHaveLength(1));
    expect(boundary.walletExports[0]).toEqual({ address: SIGNER });
    // Back on Settings, where a refusal would be reported.
    await waitFor(() => expect(screen.getByText("Preferences")).toBeTruthy());
  });

  it("saves Recovery data naming the Fluent ID, its Signer and the widget's chain", async () => {
    const saved: Blob[] = [];
    // jsdom 30 has neither; set on `URL` itself and left there, because the page revokes the
    // URL a second after the save, when this case is over.
    URL.createObjectURL = (file: Blob) => {
      saved.push(file);
      return "blob:test";
    };
    URL.revokeObjectURL = () => {};
    // jsdom navigates on an anchor's click; the page saves through one.
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();
    fireEvent.click(await waitFor(() => screen.getByText("Export private key")));

    fireEvent.click(await waitFor(() => screen.getByRole("button", { name: "Recovery data" })));

    expect(saved).toHaveLength(1);
    expect(JSON.parse((await saved[0]?.text()) ?? "")).toMatchObject({
      format: "fluent-aa-recovery",
      chainId: 20994,
      account: SMART_ACCOUNT,
      owner: SIGNER,
    });
  });

  it("offers no export when the Signer is not a wallet Privy lists for the user", async () => {
    resetBoundary({ signerLinked: false });
    render(<FluentWidget config={CONFIG} />);
    await openSettingsScreen();

    expect(screen.queryByText("Export private key")).toBeNull();
  });
});
