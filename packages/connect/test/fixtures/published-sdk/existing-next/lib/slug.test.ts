import { describe, expect, it } from "vitest";

import { slugify } from "./slug";

describe("slugify", () => {
  it("joins words with a dash", () => {
    expect(slugify("Ridge Loop")).toBe("ridge-loop");
  });

  it("drops leading and trailing punctuation", () => {
    expect(slugify("  Lakeside Path!  ")).toBe("lakeside-path");
  });
});
