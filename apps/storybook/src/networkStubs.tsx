import type { Decorator } from "@storybook/react-vite";
import { type ReactNode, useLayoutEffect } from "react";

/** A request as a stub's `body` function reads it: its URL and its body, parsed as JSON. */
export type NetworkStubRequest = { url: string; body: unknown };

/**
 * A request a story answers itself: `url` matched as a prefix, `body` sent as JSON. A `body`
 * function is called with each request and its return value sent, so one stub can answer each
 * JSON-RPC method on one URL; a promise it returns is awaited, and one that never settles leaves
 * the request unanswered, as a stalled service does.
 */
export type NetworkStub = {
  url: string;
  status?: number;
  body?: unknown | ((request: NetworkStubRequest) => unknown);
};

/** A request body as a stub reads it: parsed as JSON, else the text itself; none when empty. */
function parsedBody(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * While mounted, answers each `fetch` whose URL starts with a stub's `url` from that stub, and
 * passes any other request on unchanged. Installed in a layout effect, so it is in place before
 * any effect of the story below it runs.
 */
function StubbedNetwork({ stubs, children }: { stubs: NetworkStub[]; children: ReactNode }) {
  useLayoutEffect(() => {
    const original = globalThis.fetch;
    const stubbed: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const stub = stubs.find((candidate) => url.startsWith(candidate.url));
      if (!stub) return original(input, init);
      const text =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : undefined;
      const body =
        typeof stub.body === "function"
          ? await stub.body({ url, body: parsedBody(text) })
          : stub.body;
      return new Response(JSON.stringify(body ?? null), {
        status: stub.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    };
    globalThis.fetch = stubbed;
    return () => {
      if (globalThis.fetch === stubbed) globalThis.fetch = original;
    };
  }, [stubs]);
  return children;
}

/**
 * Answers the requests a story declares in `parameters.stubs` wherever it renders: in the
 * Storybook and its Chromium run, which have no fake network, as the render test's fake network
 * answers them in jsdom. A request no stub matches still goes out, so the render test still
 * reports it.
 */
export const withNetworkStubs: Decorator = (Story, { parameters }) => (
  <StubbedNetwork stubs={(parameters.stubs ?? []) as NetworkStub[]}>
    <Story />
  </StubbedNetwork>
);
