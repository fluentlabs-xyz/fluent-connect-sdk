/**
 * @vitest-environment jsdom
 *
 * An App's own Batch operation, sent through the `widget` of the render context, that fails
 * after its Review has closed: when the gas cannot be paid, in ETH or in a Gas token, the widget
 * tells the person in one toast and the App still receives the rejection as it was thrown; any
 * other failure (a revert, Fluent or the bundler unreachable, any other refusal) reaches the App
 * alone, for the App to show.
 *
 * The widget runs for real, signed in to a Fluent ID on mount as `FluentWidget.fluentId.test.tsx`
 * describes; Quick sign stays on, so no Review is shown.
 *
 * Fakes, and nothing else (`test/fakes/fluentId.ts` says what each mirrors and how):
 * - `@privy-io/react-auth` 2.25.0: the signed-in user and its Signer;
 * - `@zerodev/sdk` 5.5.10 `createKernelAccount` and `@zerodev/ecdsa-validator` 5.4.9
 *   `signerToEcdsaValidator`: the smart account at `SMART_ACCOUNT`;
 * - `@reown/appkit/react` 1.8.20 `createAppKit` and `useAppKit`, the External wallet modal;
 * - `fetch`: the widget chain, the ZeroDev bundler, the sponsorship paymaster and
 *   fluent-connect-service; a case may answer some of the ZeroDev bundler's JSON-RPC methods
 *   itself, in front of those fakes, with the errors the bundler and its ERC-20 paymaster return
 *   (a revert at estimation, an `AA50` postOp revert, an `AA25` nonce refusal).
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";

import { type Boundary, boundary, resetBoundary, stubNetwork } from "../../test/fakes/fluentId";
import type { FluentWidgetConfig } from "../core/config";
import { resetAuthTokenSessions } from "./hooks/useAuthToken";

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
type FluentWidgetRenderContext = import("./FluentWidget").FluentWidgetRenderContext;

const CONFIG: FluentWidgetConfig = {
  appId: "app_00000000000000000000000000000000",
  privyClientId: "client-test",
  network: "testnet",
  reputationEnabled: false,
  disableAnalytics: true,
};

const CALLS = [{ to: "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E" as const, data: "0x" as const }];
const BUNDLER_HOST = "rpc.zerodev.app";

const TOAST_TITLE = "Transaction not sent";
const CANNOT_PAY_GAS =
  "Not enough ETH to pay the network fee. Add ETH, or choose USDnr as the Gas payment in Settings.";
const GAS_TOKEN_CANNOT_PAY =
  "Not enough USDnr to pay the network fee. Pay the fee in ETH or add USDnr.";
/** Every toast the widget shows, as the person reads it: its title and its description. */
function toasts(): Array<{ title: string; description: string }> {
  return Array.from(document.querySelectorAll('[data-slot="toast"]')).map((toast) => ({
    title: toast.querySelector('[data-slot="toast-title"]')?.textContent ?? "",
    description: toast.querySelector('[data-slot="toast-description"]')?.textContent ?? "",
  }));
}

/** A JSON-RPC error as the ZeroDev bundler answers one: HTTP 200 with an `error` member. */
function bundlerError(id: unknown, error: { code: number; message: string; data?: Hex }) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** The ZeroDev bundler's own answer to some of its methods, ahead of `test/fakes/fluentId.ts`. */
type BundlerAnswers = Record<string, (id: unknown) => Response>;

/** Puts `answers` in front of the fake network for the bundler's methods they name. */
function answerAtBundler(answers: BundlerAnswers) {
  const network = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "object" && "url" in input ? input.url : String(input);
    const url = new URL(href, "http://localhost");
    if (url.hostname === BUNDLER_HOST && typeof init?.body === "string") {
      const { id, method } = JSON.parse(init.body) as { id?: unknown; method?: string };
      const answer = method === undefined ? undefined : answers[method];
      if (answer) return Promise.resolve(answer(id));
    }
    return network(input, init);
  });
}

let renderContext: FluentWidgetRenderContext | null = null;

/** Renders the widget and waits for the Fluent ID it signs in to on mount. */
async function signedInWidget(): Promise<FluentWidgetRenderContext["widget"]> {
  render(
    <FluentWidget
      config={CONFIG}
      renderHome={(context) => {
        renderContext = context;
        return <div data-testid="home" />;
      }}
    />,
  );
  await waitFor(() => expect(renderContext?.session).toBeTruthy(), { timeout: 15_000 });
  await waitFor(() => expect(renderContext?.widget.signingMode).toBe("silent"));
  return (renderContext as FluentWidgetRenderContext).widget;
}

/** Sends the App's operation and returns what `execute()` rejected with. */
async function failingSend(
  widget: FluentWidgetRenderContext["widget"],
  gasPayment?: { symbol: string; sponsorship?: "auto" | "never" },
): Promise<unknown> {
  const outcome = await widget
    .createBatchOp({ calls: CALLS })
    .execute(gasPayment ? { gasPayment } : undefined)
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  expect(outcome).toBeInstanceOf(Error);
  return outcome;
}

beforeEach(() => {
  renderContext = null;
  resetBoundary();
  resetAuthTokenSessions();
  window.localStorage.clear();
  window.sessionStorage.clear();
  stubNetwork();
  for (const method of ["log", "debug", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("an App operation whose gas cannot be paid", () => {
  it("toasts the ETH sentence when Sponsorship is refused, and rejects as thrown", async () => {
    boundary.sponsorship = "denies";
    boundary.submissions = ["reject"];
    const widget = await signedInWidget();

    const error = await failingSend(widget);

    expect(error).toMatchObject({ name: "FluentSponsorshipFallbackError", code: "denied" });
    expect((error as Error).message).toMatch(/^Gas sponsorship failed: /);
    await waitFor(() =>
      expect(toasts()).toEqual([{ title: TOAST_TITLE, description: CANNOT_PAY_GAS }]),
    );
  }, 30_000);

  it("toasts the ETH sentence when the App asks for no Sponsorship", async () => {
    boundary.submissions = ["reject"];
    const widget = await signedInWidget();

    const error = await failingSend(widget, { symbol: "ETH", sponsorship: "never" });

    expect((error as Error).message).toMatch(/AA21/);
    await waitFor(() =>
      expect(toasts()).toEqual([{ title: TOAST_TITLE, description: CANNOT_PAY_GAS }]),
    );
  }, 30_000);

  it("toasts the Gas token's sentence when the Gas token cannot pay the fee", async () => {
    answerAtBundler({
      zd_sponsorUserOperation: (id) =>
        bundlerError(id, {
          code: -32500,
          message: "UserOperation reverted during simulation with reason: AA50 postOp reverted",
          // `TransferFromFailed()`, the Gas token's `transferFrom` in `postOp`.
          data: "0x7939f424",
        }),
    });
    const widget = await signedInWidget();

    const error = await failingSend(widget, { symbol: "USDnr" });

    expect(error).toMatchObject({ name: "FluentGasPaymentError", code: "insufficient_gas_token" });
    await waitFor(() =>
      expect(toasts()).toEqual([{ title: TOAST_TITLE, description: GAS_TOKEN_CANNOT_PAY }]),
    );
  }, 30_000);
});

type OtherFailure = {
  script: Partial<Boundary>;
  bundler?: BundlerAnswers;
  gasPayment?: { symbol: string; sponsorship?: "auto" | "never" };
  rejects: RegExp;
};

const OTHER_FAILURES: Record<string, OtherFailure> = {
  "its calls revert at the bundler's estimate": {
    script: {},
    bundler: {
      eth_estimateUserOperationGas: (id) =>
        bundlerError(id, {
          code: -32521,
          message: "execution reverted: ERC20: transfer amount exceeds balance",
        }),
    },
    gasPayment: { symbol: "ETH", sponsorship: "never" },
    rejects: /execution reverted/i,
  },
  "the operation is mined and its calls revert": {
    script: { operationReverts: true },
    gasPayment: { symbol: "ETH", sponsorship: "never" },
    rejects: /execution failed/i,
  },
  "Fluent cannot be reached and the account cannot pay the gas": {
    script: { sponsorship: "no_response", submissions: ["reject"] },
    rejects: /^Fluent could not be reached/,
  },
  "the bundler gets the submission and gives no answer": {
    script: { submissions: ["no_response"] },
    gasPayment: { symbol: "ETH", sponsorship: "never" },
    rejects: /./,
  },
  "the bundler refuses the submission for another reason": {
    script: {},
    bundler: {
      eth_sendUserOperation: (id) =>
        bundlerError(id, { code: -32500, message: "AA25 invalid account nonce" }),
    },
    gasPayment: { symbol: "ETH", sponsorship: "never" },
    rejects: /./,
  },
};

describe("an App operation that fails for another reason", () => {
  it.each(Object.entries(OTHER_FAILURES))(
    "reaches the App as its rejection, with no toast from the widget, when %s",
    async (_when, failure) => {
      Object.assign(boundary, failure.script);
      if (failure.bundler) answerAtBundler(failure.bundler);
      const widget = await signedInWidget();

      const error = await failingSend(widget, failure.gasPayment);

      expect((error as Error).message).toMatch(failure.rejects);
      // A toast, had there been one, is added before the rejection; this flushes its render.
      await act(async () => {});
      expect(toasts()).toEqual([]);
    },
    30_000,
  );
});
