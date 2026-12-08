/**
 * @vitest-environment jsdom
 *
 * The Settings screen's one status line, and what it says about a User setting the connected
 * account cannot have. The card is mounted for real, because a failed read the controller
 * reports reaches the person only if the card renders it.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WalletMenuActionCard, type FluentSettingsPasskey } from "./WalletMenuActionCard";
import type { FluentWidgetConfig } from "../core/config";
import { createFluentRecoveryData, type FluentRecoveryData } from "../core/recoveryData";
import type { FluentAccountType } from "../widget/batchOperation";

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  // The families request needs a session and a tab nothing here opens; off, so
  // this test makes no request at all.
  reputationEnabled: false,
  disableAnalytics: true,
};

const EXTERNAL_WALLET = "0x2222222222222222222222222222222222222222" as const;
const SMART_ACCOUNT = "0x092AE7564C6611a114C20C6df766B5B35A52334A" as const;

function renderSettings(props?: {
  settingsError?: string | null;
  accountKind?: FluentAccountType;
  connectedAddress?: string;
  smartAccountAddress?: string;
  gasPaymentToken?: string;
  silentSigningEnabled?: boolean;
  onAddPasskey?: () => Promise<void>;
  onRemovePasskey?: (credentialId: string) => Promise<void>;
  passkeys?: readonly FluentSettingsPasskey[];
  onExportPrivateKey?: () => Promise<void>;
  recoveryData?: FluentRecoveryData;
}) {
  return render(<SettingsCard {...props} />);
}

/** The card with the `tab` its own rows change, as the widget holds it. */
function SettingsCard(props: Parameters<typeof renderSettings>[0]) {
  const [tab, setTab] = useState("settings");
  return (
    <WalletMenuActionCard
      track={() => {}}
      session={null}
      faucetBusy={false}
      onFaucet={() => {}}
      config={CONFIG}
      gasPaymentToken={props?.gasPaymentToken ?? "ETH"}
      onGasPaymentTokenChange={() => {}}
      silentSigningEnabled={props?.silentSigningEnabled ?? false}
      onSilentSigningChange={() => {}}
      onDisconnect={() => {}}
      onConnectWithX={() => {}}
      tab={tab}
      onTabChange={setTab}
      settingsError={props?.settingsError ?? null}
      accountKind={props?.accountKind}
      connectedAddress={props?.connectedAddress}
      smartAccountAddress={props?.smartAccountAddress}
      onAddPasskey={props?.onAddPasskey}
      onRemovePasskey={props?.onRemovePasskey}
      passkeys={props?.passkeys}
      onExportPrivateKey={props?.onExportPrivateKey}
      recoveryData={props?.recoveryData}
    />
  );
}

const quickSignSwitch = () => screen.getByRole("switch", { name: /quick sign/i });
const gasPaymentSelect = () => screen.getByRole("combobox", { name: /gas payment/i });
/** Quick sign is a span with `aria-disabled`, Gas payment a real disabled button. */
const isDisabled = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true" || element.hasAttribute("disabled");

afterEach(cleanup);

describe("WalletMenuActionCard: the Settings status line", () => {
  it("renders the message a failed settings read reports", () => {
    renderSettings({ settingsError: "Could not reach Fluent Connect." });

    expect(screen.getByRole("status").textContent).toBe("Could not reach Fluent Connect.");
  });

  it("shows no status line when there is nothing to report", () => {
    renderSettings();

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("still shows the Quick sign switch in the position it was given", () => {
    renderSettings({ settingsError: "Could not reach Fluent Connect." });

    // The panel is not replaced by the error: the person can still see, and
    // change, the setting the read failed to load.
    const quickSign = quickSignSwitch();
    expect(quickSign.getAttribute("aria-checked")).toBe("false");
  });
});

describe("WalletMenuActionCard: Settings for an External wallet", () => {
  const AVAILABLE_WITH_SMART = "Available with a Fluent smart account";

  it("offers neither setting, and says why", () => {
    renderSettings({ accountKind: "eoa", connectedAddress: EXTERNAL_WALLET });

    expect(screen.getAllByText(AVAILABLE_WITH_SMART)).toHaveLength(2);
    expect(screen.queryByText(/sign transactions without a confirmation popup/i)).toBeNull();
    expect(screen.queryByText(/token used to pay transaction fees/i)).toBeNull();
    expect(isDisabled(quickSignSwitch())).toBe(true);
    expect(isDisabled(gasPaymentSelect())).toBe(true);
  });

  it("shows Quick sign off, whatever the widget is holding", () => {
    // A switch standing on reads as "your transactions are signed without a popup",
    // and an External wallet confirms every one of them in the wallet.
    renderSettings({
      accountKind: "eoa",
      connectedAddress: EXTERNAL_WALLET,
      silentSigningEnabled: true,
    });

    expect(quickSignSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("shows ETH as the Gas payment, whatever the App configured", () => {
    // An External wallet pays the chain's own gas on every call, so a stored or
    // configured USDnr under a disabled selector would name a token no fee of
    // theirs is ever charged to.
    renderSettings({
      accountKind: "eoa",
      connectedAddress: EXTERNAL_WALLET,
      gasPaymentToken: "USDnr",
    });

    expect(gasPaymentSelect().textContent).toContain("ETH");
  });

  it("hides the faucet, which funds a Fluent ID", () => {
    renderSettings({ accountKind: "eoa", connectedAddress: EXTERNAL_WALLET });

    expect(screen.queryByText("Faucet")).toBeNull();
    expect(screen.queryByText(/connect fluent id first/i)).toBeNull();
  });

  it("sends Explorer to the External wallet's own address", () => {
    const opened: string[] = [];
    vi.stubGlobal("open", (url: string | URL) => {
      opened.push(String(url));
      return null;
    });
    try {
      renderSettings({ accountKind: "eoa", connectedAddress: EXTERNAL_WALLET });

      const explorer = screen.getByText("View account on explorer");
      expect(screen.queryByText("View Fluent ID on explorer")).toBeNull();
      explorer.click();

      expect(opened).toHaveLength(1);
      expect(opened[0]).toContain(EXTERNAL_WALLET);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("WalletMenuActionCard: Settings for a Fluent ID", () => {
  it("offers both settings, the faucet and the Fluent ID's explorer link", () => {
    renderSettings({
      accountKind: "smart",
      connectedAddress: SMART_ACCOUNT,
      smartAccountAddress: SMART_ACCOUNT,
      silentSigningEnabled: true,
      gasPaymentToken: "USDnr",
    });

    expect(screen.queryByText(/available with a fluent smart account/i)).toBeNull();
    expect(screen.getByText(/sign transactions without a confirmation popup/i)).toBeTruthy();
    expect(screen.getByText(/token used to pay transaction fees/i)).toBeTruthy();
    expect(quickSignSwitch().getAttribute("aria-checked")).toBe("true");
    expect(isDisabled(quickSignSwitch())).toBe(false);
    expect(isDisabled(gasPaymentSelect())).toBe(false);
    expect(gasPaymentSelect().textContent).toContain("USDnr");
    expect(screen.getByText("Faucet")).toBeTruthy();
    expect(screen.getByText("View Fluent ID on explorer")).toBeTruthy();
  });

  it("reads the same way with no account kind given, as the harnesses mount it", () => {
    renderSettings({ smartAccountAddress: SMART_ACCOUNT, connectedAddress: SMART_ACCOUNT });

    expect(screen.queryByText(/available with a fluent smart account/i)).toBeNull();
    expect(screen.getByText("Faucet")).toBeTruthy();
    expect(screen.getByText("View Fluent ID on explorer")).toBeTruthy();
  });
});

describe("WalletMenuActionCard: Add passkey", () => {
  it("offers no Security section without a handler, as the harnesses mount it", () => {
    renderSettings({ accountKind: "smart", smartAccountAddress: SMART_ACCOUNT });

    expect(screen.queryByText("Security")).toBeNull();
    expect(screen.queryByText("Add passkey")).toBeNull();
  });

  it("registers the passkey the row was given", async () => {
    const onAddPasskey = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey,
    });

    expect(screen.getByText("Sign in without X next time")).toBeTruthy();
    screen.getByText("Add passkey").click();

    await waitFor(() => expect(onAddPasskey).toHaveBeenCalledTimes(1));
    // Settled: the row is back to its resting label, not stuck on the wait.
    await screen.findByText("Add passkey");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("lists the passkeys that are already there, above the Add row", () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey: () => Promise.resolve(),
      onRemovePasskey: () => Promise.resolve(),
      passkeys: [
        { credentialId: "cred-1", label: "iCloud Keychain", addedOn: "Oct 15, 2026" },
        { credentialId: "cred-2", label: "Chrome on Mac OS X" },
      ],
    });

    expect(screen.getByText("iCloud Keychain")).toBeTruthy();
    expect(screen.getByText("Added Oct 15, 2026")).toBeTruthy();
    expect(screen.getByText("Chrome on Mac OS X")).toBeTruthy();
    expect(screen.getByText("Add passkey")).toBeTruthy();
    expect(screen.getByText("Add another for a different device")).toBeTruthy();
  });

  it("removes the passkey whose row was asked, by its credential id", async () => {
    const onRemovePasskey = vi
      .fn<(credentialId: string) => Promise<void>>()
      .mockResolvedValue(undefined);
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey: () => Promise.resolve(),
      onRemovePasskey,
      passkeys: [
        { credentialId: "cred-1", label: "iCloud Keychain" },
        { credentialId: "cred-2", label: "Chrome on Mac OS X" },
      ],
    });

    screen.getByRole("button", { name: "Remove passkey: Chrome on Mac OS X" }).click();

    await waitFor(() => expect(onRemovePasskey).toHaveBeenCalledTimes(1));
    expect(onRemovePasskey).toHaveBeenCalledWith("cred-2");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports a removal Privy refused in the status line", async () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey: () => Promise.resolve(),
      onRemovePasskey: () => Promise.reject(new Error("Cannot unlink the only sign-in method.")),
      passkeys: [{ credentialId: "cred-1", label: "iCloud Keychain" }],
    });

    screen.getByRole("button", { name: "Remove passkey: iCloud Keychain" }).click();

    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("Cannot unlink the only sign-in method.");
    // The record is still there, so its row and the remove button must be too.
    expect(screen.getByText("iCloud Keychain")).toBeTruthy();
  });

  it("offers no remove buttons without a removal handler", () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey: () => Promise.resolve(),
      passkeys: [{ credentialId: "cred-1", label: "iCloud Keychain" }],
    });

    expect(screen.getByText("iCloud Keychain")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /remove passkey/i })).toBeNull();
  });

  it("reports a refused registration in the status line", async () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onAddPasskey: () => Promise.reject(new Error("The user closed the passkey prompt.")),
    });

    screen.getByText("Add passkey").click();

    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("The user closed the passkey prompt.");
    // The refusal is not terminal: the row stands ready for another try.
    expect(screen.getByText("Add passkey")).toBeTruthy();
  });
});

describe("WalletMenuActionCard: Export private key", () => {
  const SIGNER = "0x1111111111111111111111111111111111111111";
  const continueButton = () => screen.getByRole("button", { name: "Continue" });
  const acknowledge = () =>
    fireEvent.click(screen.getByRole("button", { name: /i understand and want to see/i }));

  it("offers no Export private key row without a handler, as an External wallet mounts it", () => {
    renderSettings({ accountKind: "eoa", connectedAddress: EXTERNAL_WALLET });

    expect(screen.queryByText("Security")).toBeNull();
    expect(screen.queryByText("Export private key")).toBeNull();
  });

  it("offers the row under Security with no passkey rows when only the export is given", () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onExportPrivateKey: () => Promise.resolve(),
    });

    expect(screen.getByText("Security")).toBeTruthy();
    expect(screen.getByText("Export private key")).toBeTruthy();
    expect(screen.queryByText("Add passkey")).toBeNull();
  });

  it("opens the Private key page, which exports nothing until the warning is acknowledged", () => {
    const onExportPrivateKey = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onExportPrivateKey,
    });

    fireEvent.click(screen.getByText("Export private key"));

    expect(screen.getByText(/anyone with this key can take your funds/i)).toBeTruthy();
    expect(screen.getByText("Your funds aren't at this key's address")).toBeTruthy();
    expect(isDisabled(continueButton())).toBe(true);
    fireEvent.click(continueButton());
    expect(onExportPrivateKey).not.toHaveBeenCalled();
  });

  it("opens one export on Continue and returns to Settings without waiting for it", async () => {
    // As Privy's promise when its dialog is closed while it connects: never settled.
    const onExportPrivateKey = vi.fn(() => new Promise<void>(() => {}));
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onExportPrivateKey,
    });

    fireEvent.click(screen.getByText("Export private key"));
    acknowledge();
    fireEvent.click(continueButton());

    expect(onExportPrivateKey).toHaveBeenCalledTimes(1);
    await screen.findByText("Preferences");
    expect(screen.getByText("Export private key")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks for the acknowledgement again each time the page is opened", async () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onExportPrivateKey: () => Promise.resolve(),
    });

    fireEvent.click(screen.getByText("Export private key"));
    acknowledge();
    fireEvent.click(continueButton());
    fireEvent.click(await screen.findByText("Export private key"));

    expect(isDisabled(continueButton())).toBe(true);
  });

  it("reports a refused export in the Settings status line", async () => {
    renderSettings({
      accountKind: "smart",
      smartAccountAddress: SMART_ACCOUNT,
      onExportPrivateKey: () => Promise.reject(new Error("The wallet could not be exported.")),
    });

    fireEvent.click(screen.getByText("Export private key"));
    acknowledge();
    fireEvent.click(continueButton());

    const status = await screen.findByRole("status");
    expect(status.textContent).toBe("Unable to export your private key. Please try again.");
    // The refusal is not terminal: the row stands ready for another try.
    expect(screen.getByText("Export private key")).toBeTruthy();
  });

  describe("the Recovery kit", () => {
    /** Every file the page handed the browser, by the name it is saved under. */
    const saved: Array<{ name: string; file: Blob }> = [];
    const recoveryData = createFluentRecoveryData({
      chainId: 20994,
      fluentIdAddress: SMART_ACCOUNT,
      signerAddress: SIGNER,
    });

    function stubDownloads() {
      saved.length = 0;
      const files = new Map<string, Blob>();
      // jsdom 30 has neither; set on `URL` itself and left there, because the page revokes a
      // URL a second after the save, when the case that saved it is over.
      URL.createObjectURL = (file: Blob) => {
        const url = `blob:test-${files.size}`;
        files.set(url, file);
        return url;
      };
      URL.revokeObjectURL = () => {};
      // jsdom navigates on an anchor's click; the page saves through one.
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        const file = files.get(this.getAttribute("href") ?? "");
        if (file) saved.push({ name: this.download, file });
      });
    }

    function openPrivateKeyPage(data: FluentRecoveryData | undefined) {
      renderSettings({
        accountKind: "smart",
        smartAccountAddress: SMART_ACCOUNT,
        onExportPrivateKey: () => Promise.resolve(),
        recoveryData: data,
      });
      fireEvent.click(screen.getByText("Export private key"));
    }

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("saves the Recovery data as JSON named for the Fluent ID, with no key in it", async () => {
      stubDownloads();
      openPrivateKeyPage(recoveryData);

      fireEvent.click(screen.getByRole("button", { name: "Recovery data" }));

      expect(saved.map(({ name }) => name)).toEqual([`fluent-aa-${SMART_ACCOUNT}.json`]);
      expect(JSON.parse((await saved[0]?.file.text()) ?? "")).toEqual(recoveryData);
    });

    it("disables the Recovery data download where there is none to save", () => {
      openPrivateKeyPage(undefined);

      expect(isDisabled(screen.getByRole("button", { name: "Recovery data" }))).toBe(true);
    });

    it("fetches the Recovery tool and saves it as one HTML file", async () => {
      stubDownloads();
      const TOOL_URL = "https://connect.fluent.xyz/aa-recovery.html";
      let toolRequests = 0;
      // The card's own balance and price reads go through the same `fetch` and are refused.
      vi.stubGlobal("fetch", async (url: unknown) => {
        if (String(url) !== TOOL_URL) throw new TypeError("Failed to fetch");
        toolRequests += 1;
        return new Response("<!doctype html><title>Recovery</title>", { status: 200 });
      });
      openPrivateKeyPage(recoveryData);

      fireEvent.click(screen.getByRole("button", { name: "Recovery tool" }));

      await waitFor(() => expect(saved).toHaveLength(1));
      expect(toolRequests).toBe(1);
      expect(saved.map(({ name }) => name)).toEqual(["fluent-aa-recovery.html"]);
      expect(await saved[0]?.file.text()).toContain("<title>Recovery</title>");
    });

    it("opens the Recovery tool in a tab when its download is refused", async () => {
      stubDownloads();
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("Failed to fetch");
      });
      const opened: string[] = [];
      vi.stubGlobal("open", (url: string) => {
        opened.push(url);
        return {};
      });
      openPrivateKeyPage(recoveryData);

      fireEvent.click(screen.getByRole("button", { name: "Recovery tool" }));

      await waitFor(() => expect(opened).toEqual(["https://connect.fluent.xyz/aa-recovery.html"]));
      expect(saved).toHaveLength(0);
      expect(screen.queryByRole("status")).toBeNull();
    });
  });
});
