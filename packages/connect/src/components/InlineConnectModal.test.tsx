// @vitest-environment jsdom
/*
 * The sign-in dialog in jsdom. The first suite mounts it with the dialog primitive reduced to
 * plain elements, to read every screen and control the person sees and to drive the controller
 * through real clicks, edits and submissions; the second mounts the real dialog under
 * StrictMode, for focus and timers. Only Privy, the external login boundary, is faked.
 */
import {
  act as domAct,
  cleanup,
  fireEvent,
  render as renderDom,
  type RenderResult,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { FluentWidgetConfig } from "../core/config";
import { InlineConnectModal } from "./InlineConnectModal";
import { toast } from "./ui/toast";
import { getPendingInlineOAuth, hasPendingInlineOAuth } from "../utils/inlineOAuth";
vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => auth,
  useWallets: () => walletState,
  useLoginWithEmail: () => ({ sendCode, loginWithCode }),
  useLoginWithOAuth: () => ({ initOAuth, state: oauthState }),
  useLoginWithTelegram: () => ({ login: loginWithTelegram, state: { status: "initial" } }),
  useLoginWithPasskey: () => ({ loginWithPasskey }),
  useCreateWallet: () => ({ createWallet }),
  useModalStatus: () => ({ isOpen: securityPromptOpen }),
  Captcha: (captcha: CaptchaProps) => {
    captchaProps = captcha;
    return React.createElement("div", { "data-testid": "captcha" });
  },
}));
vi.mock("./ui/dialog", () => ({
  Dialog: ({
    children,
    open,
  }: {
    children?: React.ReactNode;
    open?: boolean;
    onOpenChange?: unknown;
  }) => {
    React.useEffect(() => {
      dialogMounts++;
    }, []);
    return React.createElement("dialog", { open }, children);
  },
  DialogContent: ({
    children,
    className,
  }: {
    children?: React.ReactNode;
    className?: string;
    initialFocus?: unknown;
  }) => React.createElement("section", { className }, children),
  DialogHeader: ({ children, className }: { children?: React.ReactNode; className?: string }) =>
    React.createElement("div", { className }, children),
  DialogTitle: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("h2", null, children),
  DialogDescription: ({
    children,
    className,
  }: {
    children?: React.ReactNode;
    className?: string;
  }) => React.createElement("p", { className }, children),
}));

type CaptchaProps = { onError: () => void; onUnsupported: () => void; onSuccess: () => void };
type AnyMock = Mock<(...args: unknown[]) => unknown>;
type PrivyAccount = { type?: string; walletClientType?: string; chainType?: string };
/** The props each test hands the dialog; tests delete and swap the wallet's members. */
type TestProps = {
  open: boolean;
  onClose: AnyMock;
  onFluentLogin: AnyMock;
  onRetry: AnyMock;
  track: AnyMock;
  onExternalWalletSelected: AnyMock;
  config?: Partial<FluentWidgetConfig>;
  wallet: {
    configured: boolean;
    connected?: boolean;
    open: AnyMock;
    connectChoice?: AnyMock;
    choices?: Array<{ id: string; name: string; handoff?: boolean }>;
  };
};

let view: RenderResult | undefined;
let captchaProps: CaptchaProps | undefined;
let auth: {
  ready: boolean;
  authenticated: boolean;
  user: { id: string; linkedAccounts: PrivyAccount[] } | null;
};
let walletState: { ready: boolean; wallets: PrivyAccount[] };
let oauthState: { status: string; error?: Error };
let props: TestProps;
let sendCode: AnyMock;
let loginWithCode: AnyMock;
let initOAuth: AnyMock;
let loginWithPasskey: AnyMock;
let loginWithTelegram: AnyMock;
let createWallet: AnyMock;
let dialogMounts: number;
let securityPromptOpen: boolean;
// The titles of the error toasts open now, in the order they were raised: what the person sees
// slide in, read off the widget's own toast manager the way its `Toaster` reads it.
let openToasts: Map<string, { type?: string; title?: string }>;
let unsubscribeToasts: () => void;
const recordToast: Parameters<(typeof toast)[" subscribe"]>[0] = ({ action, options }) => {
  if (action === "add") openToasts.set(options.id, options);
  if (action === "close") {
    if (options.id === undefined) openToasts.clear();
    else openToasts.delete(options.id);
  }
};
const errorToasts = () =>
  [...openToasts.values()].filter((t) => t.type === "error").map((t) => t.title);
const deferred = () => {
  let resolve!: (value?: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
/** Lets the promise chains a handler started settle, without moving the faked clock. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
function setup(pending = false) {
  if (pending) window.sessionStorage.setItem("fluent:inline-oauth:v1", String(Date.now()));
  // The fakes stand in for the wallet state and config types the dialog declares.
  const element = () =>
    React.createElement(
      InlineConnectModal,
      props as unknown as React.ComponentProps<typeof InlineConnectModal>,
    );
  const render = () => {
    if (view) view.rerender(element());
    else view = renderDom(element());
  };
  render();
  return render;
}
function unmount() {
  view?.unmount();
  view = undefined;
}
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
// Undefined when no button has that label, which several tests assert.
const button = (name: string) => buttons().find((node) => node.textContent === name);
async function click(name: string) {
  const target = button(name);
  expect(target, `no button "${name}"`).toBeDefined();
  await domAct(async () => {
    fireEvent.click(target!);
    await settle();
  });
}
const labels = () => buttons().map((node) => node.textContent);
const screen = () => document.querySelector("[data-auth-screen]")?.getAttribute("data-auth-screen");
const headings = () => [...document.querySelectorAll("h2")].map((node) => node.textContent);
const field = () => document.querySelector("input") as HTMLInputElement;
function input(value: string) {
  domAct(() => {
    fireEvent.change(field(), { target: { value } });
  });
}
async function submit() {
  await domAct(async () => {
    fireEvent.submit(document.querySelector("form")!);
    await settle();
  });
}
async function emailStep() {
  await click("Continue with email");
  input("rook@example.com");
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  captchaProps = undefined;
  auth = { ready: true, authenticated: false, user: null };
  walletState = { ready: true, wallets: [] };
  oauthState = { status: "initial" };
  sendCode = vi.fn().mockResolvedValue(undefined);
  loginWithCode = vi.fn().mockResolvedValue(undefined);
  initOAuth = vi.fn().mockResolvedValue(undefined);
  loginWithPasskey = vi.fn().mockResolvedValue(undefined);
  loginWithTelegram = vi.fn().mockResolvedValue(undefined);
  createWallet = vi.fn().mockResolvedValue(undefined);
  dialogMounts = 0;
  securityPromptOpen = false;
  openToasts = new Map();
  unsubscribeToasts = toast[" subscribe"](recordToast);
  props = {
    open: true,
    onClose: vi.fn(),
    onFluentLogin: vi.fn(),
    onRetry: vi.fn(),
    track: vi.fn(),
    onExternalWalletSelected: vi.fn(),
    // A passkey is not offered by default; the passkey scenarios below opt in to it the way
    // an App does, and one test clears this to see the default dialog.
    config: { enabledAuthMethods: ["google", "email", "passkey"] },
    wallet: {
      configured: true,
      open: vi.fn(),
      connectChoice: vi.fn().mockResolvedValue(undefined),
      choices: [
        { id: "metamask-1", name: "MetaMask" },
        { id: "rabby-1", name: "Rabby" },
      ],
    },
  };
});
afterEach(() => {
  unmount();
  cleanup();
  unsubscribeToasts();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Fluent inline login", () => {
  it("offers Telegram only when enabled and starts its headless login", async () => {
    props.config = { enabledAuthMethods: ["telegram"] };
    setup();
    expect(button("Continue with Telegram")).toBeTruthy();
    expect(button("Continue with Google")).toBeUndefined();
    await click("Continue with Telegram");
    expect(loginWithTelegram).toHaveBeenCalledTimes(1);
    expect(initOAuth).not.toHaveBeenCalled();
    expect(props.onFluentLogin).toHaveBeenCalledTimes(1);
  });

  it("keeps Telegram login ready after StrictMode replays its effects", async () => {
    props.config = { enabledAuthMethods: ["telegram"] };
    view = renderDom(
      <React.StrictMode>
        {/* The wallet fake has the same reduced external-boundary shape as setup(). */}
        <InlineConnectModal
          {...(props as unknown as React.ComponentProps<typeof InlineConnectModal>)}
        />
      </React.StrictMode>,
    );
    await click("Continue with Telegram");
    expect(loginWithTelegram).toHaveBeenCalledTimes(1);
    expect(errorToasts()).toEqual([]);
  });

  it("lets a canceled Telegram login be retried in the same dialog", async () => {
    props.config = { enabledAuthMethods: ["telegram"] };
    loginWithTelegram.mockRejectedValueOnce(new Error("Telegram login canceled"));
    setup();
    await click("Continue with Telegram");
    expect(button("Continue with Telegram")?.disabled).toBe(false);
    expect(errorToasts()).toContain("Telegram login canceled");
    await click("Continue with Telegram");
    expect(loginWithTelegram).toHaveBeenCalledTimes(2);
  });

  it("lists passkey after email, logs in with it once, and prepares the Signer", async () => {
    const render = setup();
    expect(loginWithPasskey).not.toHaveBeenCalled();
    expect(labels().slice(0, 5)).toEqual([
      "Continue with X",
      "Continue with Google",
      "Continue with email",
      "Continue with passkey",
      "Connect with other wallets",
    ]);
    expect(props.onFluentLogin).not.toHaveBeenCalled();
    const pending = deferred();
    loginWithPasskey.mockReturnValueOnce(pending.promise);
    const signIn = button("Continue with passkey")!;
    // Two activations before the dialog re-renders: the second must start nothing.
    domAct(() => {
      fireEvent.click(signIn);
      fireEvent.click(signIn);
    });
    expect(loginWithPasskey).toHaveBeenCalledTimes(1);
    expect(props.onFluentLogin).toHaveBeenCalledTimes(1);
    expect(props.track).toHaveBeenCalledWith("connect_method_selected", { method: "fluent" });
    expect(button("Signing in…")?.disabled).toBe(true);
    expect(button("Continue with X")?.disabled).toBe(true);
    expect(initOAuth).not.toHaveBeenCalled();
    expect(hasPendingInlineOAuth()).toBe(false);
    await domAct(async () => {
      auth = {
        ready: true,
        authenticated: true,
        user: { id: "passkey-user", linkedAccounts: [] },
      };
      pending.resolve();
      await settle();
    });
    render();
    expect(screen()).toBe("connecting");
    expect(createWallet).toHaveBeenCalledTimes(1);
    expect(dialogMounts).toBe(1);
  });
  it("keeps passkey cancellation retryable in the same dialog", async () => {
    setup();
    loginWithPasskey.mockRejectedValueOnce(new Error("Passkey request cancelled"));
    await click("Continue with passkey");
    expect(screen()).toBe("choice");
    expect(errorToasts()).toEqual(["Passkey request cancelled"]);
    expect(button("Continue with passkey")?.disabled).toBe(false);
    expect(createWallet).not.toHaveBeenCalled();
    await click("Continue with passkey");
    expect(loginWithPasskey).toHaveBeenCalledTimes(2);
    expect(screen()).toBe("connecting");
    expect(errorToasts()).toEqual([]);
    expect(dialogMounts).toBe(1);
  });
  it("raises a failed sign-in as a toast that closes with the dialog", async () => {
    const render = setup();
    loginWithPasskey.mockRejectedValueOnce(new Error("Login with passkey not allowed"));
    await click("Continue with passkey");
    expect(errorToasts()).toEqual(["Login with passkey not allowed"]);
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
    props.open = false;
    render();
    expect(errorToasts()).toEqual([]);
  });
  it("ignores a late passkey response after the dialog is closed", async () => {
    const render = setup();
    const pending = deferred();
    loginWithPasskey.mockReturnValueOnce(pending.promise);
    domAct(() => {
      fireEvent.click(button("Continue with passkey")!);
    });
    props.open = false;
    render();
    await domAct(async () => {
      pending.resolve();
      await settle();
    });
    props.open = true;
    render();
    expect(screen()).toBe("choice");
    expect(createWallet).not.toHaveBeenCalled();
  });
  it("keeps one dialog and captcha mounted through email, code, errors, and Back", async () => {
    setup();
    await emailStep();
    await submit();
    expect(sendCode).toHaveBeenCalledWith({ email: "rook@example.com" });
    expect(screen()).toBe("code");
    expect(button("Resend code in 30s")?.disabled).toBe(true);
    loginWithCode.mockRejectedValueOnce(new Error("Invalid code"));
    input("123456");
    await submit();
    expect(loginWithCode).toHaveBeenCalledWith({ code: "123456" });
    expect(errorToasts()).toEqual(["Invalid code"]);
    expect(screen()).toBe("code");
    await click("Change email");
    await click("Back");
    expect(screen()).toBe("choice");
    expect(props.onFluentLogin).toHaveBeenCalledTimes(1);
    expect(dialogMounts).toBe(1);
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(document.querySelectorAll("[data-testid=captcha]")).toHaveLength(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });
  it("blocks duplicate submissions and ignores late results after closing", async () => {
    const render = setup();
    await emailStep();
    const request = deferred();
    sendCode.mockReturnValue(request.promise);
    await submit();
    await submit();
    expect(sendCode).toHaveBeenCalledTimes(1);
    expect(button("Sending code…")?.disabled).toBe(true);
    props.open = false;
    render();
    await domAct(async () => {
      request.resolve();
      await settle();
    });
    props.open = true;
    render();
    expect(screen()).toBe("choice");
    expect(dialogMounts).toBe(1);
  });
  it("keeps failed email delivery retryable and validates codes before submitting", async () => {
    setup();
    await emailStep();
    sendCode.mockRejectedValueOnce(new Error("Email unavailable"));
    await submit();
    expect(screen()).toBe("email");
    await submit();
    input("12");
    await submit();
    expect(loginWithCode).not.toHaveBeenCalled();
    expect(errorToasts()).toEqual(["Enter the 6-digit code."]);
    domAct(() => vi.advanceTimersByTime(30000));
    // One timer per rendered second; advance with renders to model a real page.
    for (let i = 0; i < 30; i++) domAct(() => vi.advanceTimersByTime(1000));
    await click("Resend code");
    expect(sendCode).toHaveBeenCalledTimes(3);
  });
  it("creates a missing Signer exactly once after an email login", async () => {
    const render = setup();
    await emailStep();
    await submit();
    input("123456");
    await submit();
    auth = {
      ready: true,
      authenticated: true,
      user: { id: "user-1", linkedAccounts: [] },
    };
    render();
    render();
    expect(screen()).toBe("connecting");
    expect(createWallet).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-testid=captcha]")).toHaveLength(0);
    expect(props.onClose).not.toHaveBeenCalled();
  });
  it("waits for an existing Signer to hydrate without creating another", async () => {
    const render = setup();
    await click("Continue with passkey");
    auth = {
      ready: true,
      authenticated: true,
      user: {
        id: "returning",
        linkedAccounts: [{ type: "wallet", walletClientType: "privy", chainType: "ethereum" }],
      },
    };
    render();
    expect(createWallet).not.toHaveBeenCalled();
    walletState = {
      ready: true,
      wallets: [{ walletClientType: "privy", chainType: "ethereum" }],
    };
    render();
    expect(createWallet).not.toHaveBeenCalled();
  });
  it("shows a failed Signer creation and retries only when the person asks", async () => {
    const render = setup();
    await click("Continue with passkey");
    createWallet.mockRejectedValueOnce(new Error("Wallet creation failed"));
    auth = {
      ready: true,
      authenticated: true,
      user: { id: "new-user", linkedAccounts: [] },
    };
    await domAct(async () => {
      render();
      await settle();
    });
    render();
    expect(createWallet).toHaveBeenCalledTimes(1);
    expect(errorToasts()).toEqual(["Wallet creation failed"]);
    await click("Try again");
    expect(createWallet).toHaveBeenCalledTimes(2);
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });
  it("creates a slow Signer once and yields focus to Privy security prompts", async () => {
    const render = setup();
    await click("Continue with passkey");
    const pendingWallet = deferred();
    createWallet.mockReturnValue(pendingWallet.promise);
    auth = {
      ready: true,
      authenticated: true,
      user: { id: "new-user", linkedAccounts: [] },
    };
    render();
    domAct(() => vi.advanceTimersByTime(20000));
    await click("Try again");
    expect(createWallet).toHaveBeenCalledTimes(1);
    securityPromptOpen = true;
    render();
    expect(document.querySelector("dialog")?.open).toBe(false);
    securityPromptOpen = false;
    render();
    expect(document.querySelector("dialog")?.open).toBe(true);
    expect(screen()).toBe("connecting");
    expect(props.onClose).not.toHaveBeenCalled();
    await domAct(async () => {
      pendingWallet.resolve();
      await settle();
    });
  });
  it.each([
    ["Google", "google"],
    ["X", "twitter"],
  ])("resumes %s in the same dialog without starting OAuth twice", async (name, provider) => {
    setup();
    await click(`Continue with ${name}`);
    expect(initOAuth).toHaveBeenCalledWith({ provider });
    expect(JSON.parse(window.sessionStorage.getItem("fluent:inline-oauth:v1")!)).toEqual({
      started: Date.now(),
      provider,
    });
    expect(headings()).toEqual([`Continue with ${name}`]);
    expect(hasPendingInlineOAuth()).toBe(true);
    expect(screen()).toBe("oauth");
    unmount();
    setup();
    expect(screen()).toBe("oauth");
    expect(headings()).toEqual([`Continue with ${name}`]);
    expect(initOAuth).toHaveBeenCalledTimes(1);
    await click("Back");
    expect(hasPendingInlineOAuth()).toBe(false);
    expect(screen()).toBe("choice");
  });
  it("keeps a rejected Google login retryable and clears its resume marker", async () => {
    setup();
    initOAuth.mockRejectedValueOnce(new Error("Google login cancelled"));
    await click("Continue with Google");
    expect(screen()).toBe("choice");
    expect(errorToasts()).toEqual(["Google login cancelled"]);
    expect(hasPendingInlineOAuth()).toBe(false);
    await click("Continue with X");
    expect(initOAuth).toHaveBeenLastCalledWith({ provider: "twitter" });
    expect(dialogMounts).toBe(1);
  });
  it("reads a bare-timestamp marker as X and ignores invalid or expired provider markers", () => {
    window.sessionStorage.setItem("fluent:inline-oauth:v1", String(Date.now()));
    expect(getPendingInlineOAuth()).toEqual({
      started: Date.now(),
      provider: "twitter",
    });
    for (const value of [
      { started: Date.now(), provider: "unknown" },
      { started: Date.now() - 600001, provider: "google" },
      { started: Date.now() + 1000, provider: "google" },
      { started: "broken", provider: "google" },
      "broken json",
    ]) {
      window.sessionStorage.setItem("fluent:inline-oauth:v1", JSON.stringify(value));
      expect(getPendingInlineOAuth()).toBeNull();
      expect(hasPendingInlineOAuth()).toBe(false);
    }
  });
  it("returns OAuth failures to the same dialog with a usable retry", async () => {
    const render = setup(true);
    oauthState = {
      status: "error",
      error: new Error("Authorization cancelled"),
    };
    render();
    expect(screen()).toBe("choice");
    expect(errorToasts()).toEqual(["Authorization cancelled"]);
    expect(hasPendingInlineOAuth()).toBe(false);
    expect(dialogMounts).toBe(1);
  });
  it("replaces the link with the wallet list inside the same dialog without requesting a connection", async () => {
    const render = setup();
    await click("Connect with other wallets");
    expect(button("Connect with other wallets")).toBeUndefined();
    expect(button("MetaMask")).toBeDefined();
    expect(button("Rabby")).toBeDefined();
    expect(props.wallet.open).not.toHaveBeenCalled();
    expect(props.wallet.connectChoice).not.toHaveBeenCalled();
    expect(props.onExternalWalletSelected).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onFluentLogin).not.toHaveBeenCalled();
    expect(dialogMounts).toBe(1);
    props.open = false;
    render();
    props.open = true;
    render();
    expect(button("Connect with other wallets")).toBeDefined();
    expect(button("MetaMask")).toBeUndefined();
  });
  it("offers the Fluent methods alone while an External wallet is connected", () => {
    props.wallet.connected = true;
    const render = setup();
    expect(labels()).toEqual([
      "Continue with X",
      "Continue with Google",
      "Continue with email",
      "Continue with passkey",
    ]);
    props.wallet.connected = false;
    render();
    expect(button("Connect with other wallets")).toBeDefined();
  });
  it("preserves custom host wallets that only expose open", async () => {
    delete props.wallet.choices;
    delete props.wallet.connectChoice;
    setup();
    await click("Connect with other wallets");
    expect(props.wallet.open).toHaveBeenCalledOnce();
    expect(props.onExternalWalletSelected).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("closes the Fluent dialog before handing off to WalletConnect", async () => {
    props.wallet.choices = [{ id: "wc", name: "WalletConnect", handoff: true }];
    props.wallet.connectChoice!.mockImplementation(async () => {
      expect(props.onClose).toHaveBeenCalledOnce();
    });
    setup();
    await click("Connect with other wallets");
    await click("WalletConnect");
    expect(props.wallet.connectChoice).toHaveBeenCalledWith("wc");
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("keeps a rejected wallet on its screen with the short error and a retry", async () => {
    setup();
    await click("Connect with other wallets");
    props.wallet.connectChoice!.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "User rejected the request.\n\nDetails: User rejected the request.\nVersion: viem@2.52.0",
        ),
        { shortMessage: "User rejected the request." },
      ),
    );
    await click("MetaMask");
    expect(props.wallet.connectChoice).toHaveBeenCalledWith("metamask-1");
    expect(screen()).toBe("wallet");
    expect(errorToasts()).toEqual(["User rejected the request."]);
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(0);
    expect(button("Rabby")).toBeUndefined();
    expect(props.onClose).not.toHaveBeenCalled();
    await click("Try again");
    expect(props.wallet.connectChoice).toHaveBeenLastCalledWith("metamask-1");
    expect(props.wallet.connectChoice).toHaveBeenCalledTimes(2);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.wallet.open).not.toHaveBeenCalled();
    expect(dialogMounts).toBe(1);
  });
  it("lets the user pick another wallet after a rejection", async () => {
    setup();
    await click("Connect with other wallets");
    props.wallet.connectChoice!.mockRejectedValueOnce(new Error("Connection rejected"));
    await click("MetaMask");
    expect(screen()).toBe("wallet");
    await click("Back");
    expect(screen()).toBe("choice");
    expect(errorToasts()).toEqual([]);
    await click("Rabby");
    expect(props.wallet.connectChoice).toHaveBeenLastCalledWith("rabby-1");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });
  it("waits for the chosen wallet on its own screen and lets the user back out", async () => {
    setup();
    await click("Connect with other wallets");
    const pending = deferred();
    props.wallet.connectChoice!.mockReturnValueOnce(pending.promise);
    domAct(() => {
      fireEvent.click(button("MetaMask")!);
    });
    expect(screen()).toBe("wallet");
    expect(button("MetaMask")).toBeUndefined();
    expect(button("Continue with X")).toBeUndefined();
    expect(headings()).toEqual(["Connecting to MetaMask"]);
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(button("Back")?.disabled).toBe(false);
    await click("Back");
    expect(screen()).toBe("choice");
    expect(button("MetaMask")?.disabled).toBe(false);
    expect(props.onClose).not.toHaveBeenCalled();
    await domAct(async () => {
      pending.resolve();
      await settle();
    });
    expect(screen()).toBe("choice");
    expect(props.onClose).not.toHaveBeenCalled();
    expect(dialogMounts).toBe(1);
  });
  it("lets external wallets connect while Privy is unavailable", async () => {
    auth.ready = false;
    setup();
    await click("Connect with other wallets");
    expect(button("MetaMask")?.disabled).toBe(false);
    await click("MetaMask");
    expect(props.wallet.connectChoice).toHaveBeenCalledWith("metamask-1");
  });
  it("does not trap users in a failed captcha or indefinite connecting spinner", async () => {
    setup();
    domAct(() => captchaProps?.onError());
    expect(errorToasts()[0]).toContain("Verification");
    await click("Retry verification");
    expect(errorToasts()).toEqual([]);
    await click("Continue with X");
    expect(button("Try again")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    await click("Back");
    expect(screen()).toBe("choice");
    expect(hasPendingInlineOAuth()).toBe(false);
  });
  it("offers only the Auth methods the App enables, in order, and always X", async () => {
    props.config = undefined;
    setup();
    expect(labels()).toEqual([
      "Continue with X",
      "Continue with Google",
      "Continue with email",
      "Connect with other wallets",
    ]);
    unmount();
    props.config = { enabledAuthMethods: ["passkey", "google"] };
    setup();
    expect(labels()).toEqual([
      "Continue with X",
      "Continue with passkey",
      "Continue with Google",
      "Connect with other wallets",
    ]);
    // An empty list is a choice, not a missing one: X survives it.
    unmount();
    props.config = { enabledAuthMethods: [] };
    setup();
    expect(labels()).toEqual(["Continue with X", "Connect with other wallets"]);
    await click("Continue with X");
    expect(initOAuth).toHaveBeenCalledWith({ provider: "twitter" });
  });
  it("expires OAuth resume intent and tolerates unavailable storage", () => {
    window.sessionStorage.setItem("fluent:inline-oauth:v1", String(Date.now() - 600001));
    expect(hasPendingInlineOAuth()).toBe(false);
    const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(hasPendingInlineOAuth()).toBe(false);
    blocked.mockRestore();
  });
});

/*
 * What the choice screen and the code steps look like: the Connect presentation the
 * Presentation package draws, holding the widget's own methods, copy and order.
 */
describe("Fluent inline login's presentation", () => {
  const connectView = () => document.querySelector<HTMLElement>('[data-slot="connect-view"]');
  const FLUENT_METHODS = [
    "Continue with X",
    "Continue with Google",
    "Continue with email",
    "Continue with passkey",
  ];

  it("draws the choice in the connect view, the Fluent methods and their footer in its panel", () => {
    setup();
    const view = connectView();
    expect(view, "the choice screen renders no connect view").not.toBeNull();
    for (const name of FLUENT_METHODS) expect(view!.contains(button(name)!), name).toBe(true);
    const benefits = within(view!).getByText("Gasless transactions and faster signing.");
    expect(within(view!).getByRole("link", { name: "Terms of Use" }).getAttribute("href")).toBe(
      "https://cdn.fluent.xyz/docs/fluent-connect-sdk-terms-of-use.pdf",
    );
    expect(within(view!).getByRole("link", { name: "Privacy Policy" }).getAttribute("href")).toBe(
      "https://cdn.fluent.xyz/docs/fluent-connect-sdk-privacy-policy.pdf",
    );
    // The footer sits under the methods, and the wallet row past it.
    const last = button("Continue with passkey")!;
    const wallet = button("Connect with other wallets")!;
    expect(last.compareDocumentPosition(benefits) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      benefits.compareDocumentPosition(wallet) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(document.body).getAllByText("Recommended")).toHaveLength(1);
  });

  it('titles the choice once, "Sign in" beside the one brand image, over one description', () => {
    setup();
    expect(headings()).toEqual(["Sign in"]);
    expect(document.querySelectorAll("img")).toHaveLength(1);
    expect(within(document.body).getAllByText("Log in or sign up to this app")).toHaveLength(1);
  });

  it("gives X the primary emphasis and each method its icon, the rest the secondary one", () => {
    setup();
    expect(button("Continue with X")!.className).toMatch(/\bbg-primary\b/);
    for (const name of FLUENT_METHODS.slice(1)) {
      expect(button(name)!.className, name).toMatch(/\bbg-button\b/);
      expect(button(name)!.className, name).not.toMatch(/\bbg-primary\b/);
    }
    for (const name of FLUENT_METHODS) {
      expect(button(name)!.querySelector('svg[aria-hidden="true"]'), name).not.toBeNull();
    }
  });

  it("renders every control on each screen as the presentation package's button", async () => {
    setup();
    const all = () => buttons().map((node) => [node.textContent, node.dataset.slot]);
    const native = () => all().filter(([, slot]) => slot !== "button");
    expect(native(), "choice").toEqual([]);
    await click("Connect with other wallets");
    expect(button("MetaMask")).toBeDefined();
    expect(native(), "wallet list").toEqual([]);
    unmount();
    setup();
    await emailStep();
    expect(native(), "email").toEqual([]);
    await submit();
    expect(screen()).toBe("code");
    expect(native(), "code").toEqual([]);
  });

  it("labels the email input through the presentation field, with its native constraints", async () => {
    setup();
    await click("Continue with email");
    const email = within(document.body).getByLabelText("Email address") as HTMLInputElement;
    expect(email).toBe(field());
    expect(email.closest('[data-slot="field"]'), "no presentation field").not.toBeNull();
    expect(email.type).toBe("email");
    expect(email.getAttribute("autocomplete")).toBe("email");
    expect(email.getAttribute("inputmode")).toBe("email");
    expect(email.maxLength).toBe(254);
    expect(email.required).toBe(true);
    input("rook@example.com");
    expect(email.value).toBe("rook@example.com");
  });

  it("labels the code input through the presentation field and keeps six digits only", async () => {
    setup();
    await emailStep();
    await submit();
    const code = within(document.body).getByLabelText("Verification code") as HTMLInputElement;
    expect(code.closest('[data-slot="field"]'), "no presentation field").not.toBeNull();
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(code.maxLength).toBe(6);
    input("12ab34567");
    expect(code.value).toBe("123456");
    await submit();
    expect(loginWithCode).toHaveBeenCalledWith({ code: "123456" });
  });

  it("disables the Fluent methods while one runs and leaves the controller's order in place", async () => {
    setup();
    const pending = deferred();
    initOAuth.mockReturnValueOnce(pending.promise);
    domAct(() => {
      fireEvent.click(button("Continue with Google")!);
    });
    expect(initOAuth).toHaveBeenCalledTimes(1);
    expect(screen()).toBe("oauth");
    await domAct(async () => {
      pending.resolve();
      await settle();
    });
    await click("Back");
    expect(labels().slice(0, 4)).toEqual(FLUENT_METHODS);
  });
});

/*
 * The same dialog mounted in jsdom under StrictMode, for what only a DOM shows: where focus
 * lands, and when the slow-wait timer and the Signer creation run again. jsdom's own window and
 * sessionStorage replace the stubbed ones, and the real `./ui/dialog` replaces the mock above:
 * these cases import the dialog and its toast manager again without it.
 */
describe("Fluent inline login in the DOM", () => {
  let view: RenderResult;
  let Modal: typeof InlineConnectModal;
  let modalToast: typeof toast;
  beforeAll(async () => {
    vi.doUnmock("./ui/dialog");
    vi.resetModules();
    ({ InlineConnectModal: Modal } = await import("./InlineConnectModal"));
    ({ toast: modalToast } = await import("./ui/toast"));
  });
  const element = () => (
    <React.StrictMode>
      <Modal {...(props as unknown as React.ComponentProps<typeof InlineConnectModal>)} />
    </React.StrictMode>
  );
  const mount = () => {
    view = renderDom(element());
    expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  };
  const rerender = () => view.rerender(element());
  const authScreen = () =>
    document.querySelector("[data-auth-screen]")?.getAttribute("data-auth-screen");
  const domButton = (name: string) => view.queryByRole("button", { name });
  const press = async (name: string) => {
    await domAct(async () => {
      fireEvent.click(domButton(name)!);
    });
  };
  const advance = (ms: number) => domAct(() => vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
    unsubscribeToasts();
    unsubscribeToasts = modalToast[" subscribe"](recordToast);
  });
  afterEach(cleanup);

  describe("focus", () => {
    let focus: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      focus = vi.spyOn(HTMLElement.prototype, "focus");
    });
    afterEach(() => focus.mockRestore());

    // The faked clock's time for the dialog's focus manager to move focus once the dialog opens.
    const focusFrame = () =>
      domAct(async () => {
        await vi.advanceTimersByTimeAsync(16);
      });

    it("focuses the heading a frame after open, the input on the email screen, and leaves it on an unrelated render", async () => {
      mount();
      // Pins current behaviour: the open effect runs before the portalled heading exists, so only the focus manager focuses it.
      expect(focus).toHaveBeenCalledTimes(0);
      await focusFrame();
      expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
      expect(focus).toHaveBeenCalledTimes(1);

      await press("Continue with email");
      expect(document.activeElement?.tagName).toBe("INPUT");
      expect(focus).toHaveBeenCalledTimes(2);

      props.track = vi.fn();
      rerender();
      await focusFrame();
      expect(document.activeElement?.tagName).toBe("INPUT");
      expect(focus).toHaveBeenCalledTimes(2);
    });

    it("focuses the new screen's heading when the screen changes", async () => {
      mount();
      await focusFrame();
      const choiceHeading = document.activeElement;
      await press("Continue with X");

      expect(authScreen()).toBe("oauth");
      // The screen's block is keyed by the screen, so the heading is a new element.
      expect(document.activeElement).not.toBe(choiceHeading);
      expect(document.activeElement?.textContent).toBe("Continue with X");
      expect(focus).toHaveBeenCalledTimes(2);
    });

    it("focuses again when the dialog reopens, and not while it is closed", async () => {
      mount();
      await focusFrame();
      props.open = false;
      rerender();
      await focusFrame();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();

      props.open = true;
      rerender();
      await focusFrame();
      expect(focus).toHaveBeenCalledTimes(2);
      expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    });
  });

  describe("the slow wait", () => {
    beforeEach(() => {
      auth = {
        ready: true,
        authenticated: true,
        user: {
          id: "returning",
          linkedAccounts: [{ type: "wallet", walletClientType: "privy", chainType: "ethereum" }],
        },
      };
    });

    it("offers Try again after 20 seconds of connecting, and an unrelated render does not restart the wait", () => {
      mount();
      expect(authScreen()).toBe("connecting");
      advance(10000);
      props.track = vi.fn();
      rerender();
      advance(9999);
      expect(domButton("Try again")).toBeNull();

      advance(1);
      expect(domButton("Try again")).not.toBeNull();
      expect(createWallet).not.toHaveBeenCalled();
    });

    it("starts a new 20-second wait after Try again", async () => {
      mount();
      advance(20000);

      await press("Try again");
      expect(props.onRetry).toHaveBeenCalledTimes(1);
      expect(domButton("Try again")).toBeNull();
      advance(19999);
      expect(domButton("Try again")).toBeNull();

      advance(1);
      expect(domButton("Try again")).not.toBeNull();
      // An existing Signer: the retry starts no creation.
      expect(createWallet).not.toHaveBeenCalled();
    });
  });

  describe("Signer creation", () => {
    beforeEach(() => {
      auth = { ready: true, authenticated: true, user: { id: "new-user", linkedAccounts: [] } };
    });

    it("creates a missing Signer once, even across StrictMode's second effect run and an unrelated render", async () => {
      mount();
      await domAct(async () => {});
      props.track = vi.fn();
      rerender();

      expect(createWallet).toHaveBeenCalledTimes(1);
    });

    it("creates the Signer again on Try again after a failure, and once only", async () => {
      createWallet.mockRejectedValueOnce(new Error("Wallet creation failed"));
      mount();
      await domAct(async () => {});
      expect(createWallet).toHaveBeenCalledTimes(1);
      expect(errorToasts()).toEqual(["Wallet creation failed"]);

      await press("Try again");
      props.track = vi.fn();
      rerender();

      expect(createWallet).toHaveBeenCalledTimes(2);
      expect(props.onRetry).toHaveBeenCalledTimes(1);
      expect(errorToasts()).toEqual([]);
    });

    it("does not create the Signer again on Try again while the first creation is still out", async () => {
      createWallet.mockReturnValue(new Promise(() => {}));
      mount();
      advance(20000);

      await press("Try again");

      expect(createWallet).toHaveBeenCalledTimes(1);
      expect(props.onRetry).toHaveBeenCalledTimes(1);
    });
  });
});
