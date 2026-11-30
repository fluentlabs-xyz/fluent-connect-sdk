/**
 * @vitest-environment jsdom
 *
 * The named states FLU-1794's acceptance criteria ask of two widget product components, read from
 * the story files under `apps/storybook` through Storybook's portable stories with the project
 * annotations of `.storybook/preview.tsx`: `Tokens/SendTokenForm` has a state whose name starts
 * with `Insufficient balance` and whose render shows the form's insufficient-balance message, and
 * `Review/TransactionReviewScreen` has a state for a Fluent ID and one for an External wallet, each
 * rendering the Review. The network answers only from a story's `parameters.stubs`, as in the
 * render test, so no story reaches a service.
 */
import { globSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { composeStories, type composeStory, setProjectAnnotations } from "@storybook/react-vite";
import { act, cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import preview from "../.storybook/preview";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type Stub = { url: string; status?: number; body?: unknown };
type Composed = ReturnType<typeof composeStory>;

/** Every composed story of the story file whose meta carries `title`, empty when none does. */
async function storiesOf(title: string): Promise<Composed[]> {
  const files = globSync("src/**/*.stories.tsx", { cwd: APP_DIR }).map((file) =>
    path.join(APP_DIR, file),
  );
  for (const file of files) {
    const module = (await import(/* @vite-ignore */ file)) as Parameters<typeof composeStories>[0];
    if ((module.default as { title?: string }).title === title) {
      // `composeStories` names each story after its export; the display name is the story's `name`.
      return Object.entries(composeStories(module) as Record<string, Composed>).map(
        ([key, story]) =>
          Object.assign(story, {
            storyName: (Reflect.get(module, key) as { name?: string }).name ?? story.storyName,
          }),
      );
    }
  }
  return [];
}

/** Answers `fetch` from the story's stubs, matched as a URL prefix, and refuses anything else. */
function stubNetwork(story: Composed) {
  const stubs = ((story.parameters as { stubs?: Stub[] }).stubs ?? []) as Stub[];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const stub = stubs.find((candidate) => url.startsWith(candidate.url));
    if (!stub) throw new TypeError(`unstubbed request: ${url}`);
    return new Response(JSON.stringify(stub.body ?? {}), {
      status: stub.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  });
}

/** The text the story draws, its portals included, once effects have settled. */
async function renderedText(story: Composed): Promise<string> {
  stubNetwork(story);
  render(createElement(story));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return document.body.textContent ?? "";
}

beforeAll(() => {
  setProjectAnnotations(preview);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Tokens/SendTokenForm", () => {
  it("has an Insufficient balance state that shows the insufficient-balance message", async () => {
    const states = (await storiesOf("Tokens/SendTokenForm")).filter((story) =>
      String(story.storyName).startsWith("Insufficient balance"),
    );

    expect(states.map((story) => story.storyName)).not.toEqual([]);
    for (const story of states) {
      expect(await renderedText(story), String(story.storyName)).toMatch(
        /Amount exceeds your \S+ balance\./,
      );
      cleanup();
    }
  });
});

describe("Review/TransactionReviewScreen", () => {
  it.each(["Fluent ID", "External wallet"])(
    "has a state for %s that renders the Review",
    async (account) => {
      const states = (await storiesOf("Review/TransactionReviewScreen")).filter((story) =>
        String(story.storyName).startsWith(account),
      );

      expect(states.map((story) => story.storyName)).not.toEqual([]);
      for (const story of states) {
        const text = await renderedText(story);
        expect(text, String(story.storyName)).toContain("Signing account");
        expect(text, String(story.storyName)).toContain("Confirm and sign");
        cleanup();
      }
    },
  );
});
