import type { Decorator } from "@storybook/react-vite";
import { type ReactNode, useLayoutEffect } from "react";

/** A request a story answers itself: `url` matched as a prefix, `body` sent as JSON. */
export type NetworkStub = { url: string; status?: number; body?: unknown };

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
      return new Response(JSON.stringify(stub.body ?? null), {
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
