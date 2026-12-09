/**
 * The App page the session key browser scenarios drive (`sessionKeys.browser.test.ts`).
 *
 * It renders the built package entry, `@fluent.xyz/connect` as `dist/index.js`, the way an App
 * does, with the config the runner injects as `window.__HARNESS__` before any script runs, and
 * exposes the public render context to the scenarios as `window.__harness`. It implements no
 * part of the SDK: every call below is a public call an App can make.
 */
import "@fluent.xyz/connect/styles.css";
import {
  FluentWidget,
  type FluentWidgetConfig,
  type FluentWidgetRenderContext,
} from "@fluent.xyz/connect";
import { Component, type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";

type HarnessConfig = {
  config: FluentWidgetConfig;
  /** How many widget instances the page mounts; the first one answers the calls below. */
  instances?: number;
  strict?: boolean;
};

/** A settled public call: its value, or the error's name, code and message. */
type Settled =
  | { ok: true; value: unknown }
  | { ok: false; pending?: true; name?: string; code?: unknown; message?: string };

declare global {
  interface Window {
    __HARNESS__: HarnessConfig;
    __harness: Record<string, unknown>;
  }
}

const harnessConfig = window.__HARNESS__;
const contexts: Array<FluentWidgetRenderContext | null> = [];
const sessions: unknown[] = [];
let renderError: string | null = null;
let captured: { execute: () => Promise<unknown> } | null = null;

const CALL = { to: "0x000000000000000000000000000000000000dEaD", value: 0n, data: "0x" } as const;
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
      const err = error as { name?: string; code?: unknown; message?: string };
      return { ok: false, name: err?.name, code: err?.code, message: err?.message };
    }
  })();
  const winner = await Promise.race([result, pending]);
  clearTimeout(timer);
  return winner;
}

function current(): FluentWidgetRenderContext {
  const context = contexts[0];
  if (!context) throw new Error("the widget has not rendered its render context yet");
  return context;
}

window.__harness = {
  ready: false,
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
  executeCaptured: () =>
    settle(() => {
      if (!captured) throw new Error("no captured operation");
      return captured.execute();
    }),
  dialogs: () => document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length,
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
  return (
    <FluentWidget
      config={harnessConfig.config}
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

const count = harnessConfig.instances ?? 1;
const tree = (
  <Boundary>
    {Array.from({ length: count }, (_, index) => (
      // The instances never reorder, so the index is a stable key.
      // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of identical instances
      <Instance key={index} index={index} />
    ))}
  </Boundary>
);
const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(harnessConfig.strict ? <StrictMode>{tree}</StrictMode> : tree);
