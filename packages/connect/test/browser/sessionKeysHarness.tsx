/**
 * The App page the session key browser scenarios drive (`sessionKeys.browser.test.ts`).
 *
 * It renders the built package entry, `@fluent.xyz/connect` as `dist/index.js`, the way an App
 * does, with the config the runner injects as `window.__HARNESS__` before any script runs, and
 * exposes the public render context to the scenarios as `window.__harness`. It implements no
 * part of the SDK: every call below is a public call an App can make.
 *
 * The buttons below the widget make a Batch operation from a real click, as an App's button
 * does: a scenario clicks them through the browser, so the call runs inside the click's user
 * activation. Each click appends `click:start` and `click:end` to `window.__trace` around the
 * synchronous part of the call, and its settled result to `window.__harness.clicks()`.
 *
 * `setConfig` renders the same widget again with a changed config, as an App does. The public
 * config derives the chain and the service from one `network`, so no App can change only one of
 * them: for that, a page whose config names `hook` renders the widget's own session hook from
 * source instead of the widget, with the settings the scenario gives, and the same buttons call
 * its `execute`.
 */
import "@fluent.xyz/connect/styles.css";
import {
  FluentWidget,
  type FluentWidgetConfig,
  type FluentWidgetRenderContext,
} from "@fluent.xyz/connect";
import { Component, type ReactNode, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";

type HarnessConfig = {
  config: FluentWidgetConfig;
  /** How many widget instances the page mounts; the first one answers the calls below. */
  instances?: number;
  strict?: boolean;
  /** Sends the widget's debug diagnostics to the console. */
  debugLogging?: boolean;
  /** Renders the session hook of this source module, with these settings, and no widget. */
  hook?: { module: string; logger: string; settings: Record<string, unknown> };
};

/** The parts of the session hook the probe page drives. */
type HookAuth = {
  restored: boolean;
  account: string | undefined;
  execute: (operation: Record<string, unknown>) => Promise<unknown>;
  loginError: string | null;
  startLogin: (method: string) => Promise<void>;
};

/** A settled public call: its value, or the error's name, code and message. */
type Settled =
  | { ok: true; value: unknown }
  | {
      ok: false;
      pending?: true;
      name?: string;
      code?: unknown;
      message?: string;
      cause?: unknown;
    };

declare global {
  interface Window {
    __HARNESS__: HarnessConfig;
    __harness: Record<string, unknown>;
    __trace?: unknown[];
  }
}

const harnessConfig = window.__HARNESS__;
const contexts: Array<FluentWidgetRenderContext | null> = [];
const sessions: unknown[] = [];
let renderError: string | null = null;
let captured: { execute: () => Promise<unknown> } | null = null;

const CALL = { to: "0x000000000000000000000000000000000000dEaD", value: 0n, data: "0x" } as const;
/** The testnet BLEND token and its staking vault: the two targets of the demo App's policy. */
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const TYPED_DATA = {
  domain: { name: "Harness", version: "1", chainId: 20994 },
  types: { Note: [{ name: "text", type: "string" }] },
  primaryType: "Note",
  message: { text: "hello" },
} as const;

/** Settles `run()` within 5 s: a call still pending then is reported as pending. */
async function settle(run: () => Promise<unknown>): Promise<Settled> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<Settled>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, pending: true }), 5_000);
  });
  const result = (async (): Promise<Settled> => {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      return failure(error);
    }
  })();
  const winner = await Promise.race([result, pending]);
  clearTimeout(timer);
  return winner;
}

/** A rejection as the scenarios read it: the error's name, code, message and cause. */
function failure(error: unknown): Settled {
  const err = error as { name?: string; code?: unknown; message?: string; cause?: unknown };
  return { ok: false, name: err?.name, code: err?.code, message: err?.message, cause: err?.cause };
}

const trace = (event: unknown) => {
  window.__trace ??= [];
  window.__trace.push(event);
};

const clicks: Settled[] = [];

/** One 32-byte ABI word of an address. */
const word = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");
const ZERO_WORD = "0".repeat(64);

/** The calls each button makes for the connected account. */
const BUTTON_CALLS = {
  // `transfer(account, 0)` on BLEND and `deposit(0, account)` on stBlend: covered by the policy.
  transfer: (account: string) => [
    { to: BLEND, value: 0n, data: `0xa9059cbb${word(account)}${ZERO_WORD}` },
  ],
  deposit: (account: string) => [
    { to: ST_BLEND, value: 0n, data: `0x6e553f65${ZERO_WORD}${word(account)}` },
  ],
  uncovered: () => [CALL],
} as const;

/** Makes and executes a Batch operation within the click that runs this, recording its result. */
function clickExecute(kind: keyof typeof BUTTON_CALLS, confirmation?: "silent" | "prompt") {
  const index = clicks.push({ ok: false, pending: true }) - 1;
  trace("click:start");
  let run: Promise<unknown>;
  try {
    const calls = BUTTON_CALLS[kind](current().widget.account.address ?? CALL.to);
    run = current()
      .widget.createBatchOp({ calls: calls as never })
      .execute(confirmation ? { confirmation } : undefined);
  } catch (error) {
    run = Promise.reject(error);
  }
  trace("click:end");
  run.then(
    () => {
      clicks[index] = { ok: true, value: "executed" };
    },
    (error) => {
      clicks[index] = failure(error);
    },
  );
}

function Actions() {
  return (
    <div>
      <button type="button" id="covered-transfer" onClick={() => clickExecute("transfer")}>
        Transfer
      </button>
      <button type="button" id="covered-deposit" onClick={() => clickExecute("deposit")}>
        Deposit
      </button>
      <button
        type="button"
        id="covered-transfer-silent"
        onClick={() => clickExecute("transfer", "silent")}
      >
        Transfer silently
      </button>
      <button
        type="button"
        id="covered-transfer-prompt"
        onClick={() => clickExecute("transfer", "prompt")}
      >
        Transfer with Review
      </button>
      <button type="button" id="uncovered" onClick={() => clickExecute("uncovered")}>
        Uncovered call
      </button>
    </div>
  );
}

function current(): FluentWidgetRenderContext {
  const context = contexts[0];
  if (!context) throw new Error("the widget has not rendered its render context yet");
  return context;
}

/** Changes the rendered config, or the hook's settings, once the page has rendered. */
let applyChange: (change: Record<string, unknown>) => void = () => {
  throw new Error("the page has not rendered yet");
};

window.__harness = {
  ready: false,
  setConfig: (change: Record<string, unknown>) => applyChange(change),
  renderError: () => renderError,
  sessions: () => sessions.length,
  status: () => contexts[0]?.status ?? null,
  account: () => contexts[0]?.widget.account.address ?? null,
  accountType: () => contexts[0]?.widget.account.type ?? null,
  openConnect: () => current().openConnect(),
  disconnect: () => settle(() => current().disconnect()),
  getAuthToken: () => settle(() => current().getAuthToken()),
  execute: () =>
    settle(() =>
      current()
        .widget.createBatchOp({ calls: [CALL] })
        .execute(),
    ),
  signMessage: () => settle(() => current().widget.signMessage({ message: "hello" })),
  signTypedData: () =>
    // The typed data above is a valid EIP-712 value; its literal type is narrower than the
    // generic parameter the sign API infers.
    settle(() => current().widget.signTypedData(TYPED_DATA as never)),
  captureOperation: () => {
    captured = current().widget.createBatchOp({ calls: [CALL] });
    return true;
  },
  captureTransfer: () => {
    captured = current().widget.createBatchOp({
      calls: BUTTON_CALLS.transfer(current().widget.account.address ?? CALL.to) as never,
    });
    return true;
  },
  executeCaptured: () =>
    settle(() => {
      if (!captured) throw new Error("no captured operation");
      return captured.execute();
    }),
  dialogs: () => document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length,
  clicks: () => clicks,
  trace: () => window.__trace ?? [],
};

class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    renderError = `${(error as Error)?.name}: ${(error as Error)?.message}`;
    window.__harness.ready = true;
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Instance({ index }: { index: number }) {
  const [config, setConfig] = useState(harnessConfig.config);
  if (index === 0) {
    applyChange = (change) => setConfig((before) => ({ ...before, ...change }));
  }
  return (
    <FluentWidget
      config={config}
      debugLogging={harnessConfig.debugLogging ?? false}
      connectButton={false}
      onSessionChange={(session) => {
        if (index === 0) sessions.push(session);
      }}
      renderHome={(context) => {
        contexts[index] = context;
        if (index === 0) window.__harness.ready = true;
        return <span data-testid={`status-${index}`}>{context.status}</span>;
      }}
    />
  );
}

/** Renders the session hook alone, answering the calls above through a context of its state. */
function HookProbe({ useAuth }: { useAuth: (settings: unknown) => HookAuth }) {
  const [settings, setSettings] = useState(harnessConfig.hook?.settings);
  applyChange = (change) => setSettings((before) => ({ ...before, ...change }));
  const auth = useAuth(settings);
  window.__harness.loginError = () => auth.loginError;
  window.__harness.startLogin = (method = "x") => settle(() => auth.startLogin(method));
  contexts[0] = {
    status: !auth.restored ? "restoring" : auth.account ? "connected" : "disconnected",
    widget: {
      account: { address: auth.account },
      createBatchOp: ({ calls }: { calls: unknown }) => ({
        // No send is reached in a hook scenario: the operation names the hook's chain id alone.
        execute: () =>
          auth.execute({
            encodedCalls: calls,
            isCurrent: () => true,
            chain: { id: settings?.chainId },
            sponsorshipUrl: "",
          }),
      }),
    },
    // Only the members the buttons and the calls above read.
  } as never;
  window.__harness.ready = true;
  return <span>{contexts[0]?.status}</span>;
}

const count = harnessConfig.instances ?? 1;
const hook = harnessConfig.hook;
// Vite rewrites an `import()` it sees to another URL, which would load a second logger module.
const load = new Function("url", "return import(url)");
if (hook) (await load(hook.logger)).setDebugLogging(true);
const useAuth = hook && (await load(hook.module)).useSessionKeyAuthState;
const tree = (
  <Boundary>
    {useAuth ? <HookProbe useAuth={useAuth} /> : null}
    {Array.from({ length: useAuth ? 0 : count }, (_, index) => (
      // The instances never reorder, so the index is a stable key.
      // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of identical instances
      <Instance key={index} index={index} />
    ))}
    <Actions />
  </Boundary>
);
const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(harnessConfig.strict ? <StrictMode>{tree}</StrictMode> : tree);
