/**
 * @vitest-environment jsdom
 *
 * The Storybook preview fails a story's browser test on any axe-core violation. It runs in jsdom
 * because the preview sets the component page, whose Docs blocks read the DOM when they load.
 */
import { describe, expect, it } from "vitest";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

describe("the preview", () => {
  it("fails a story on any axe-core violation", async () => {
    const preview = record((await import("../.storybook/preview")).default);
    expect(record(record(preview.parameters).a11y).test).toBe("error");
  });
});
