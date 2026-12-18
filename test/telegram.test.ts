import { describe, expect, it } from "vitest";
import { splitText } from "../src/telegram";

describe("splitText", () => {
  it("leaves short text alone", () => {
    expect(splitText("שלום")).toEqual(["שלום"]);
  });
  it("splits long text at line breaks and loses nothing", () => {
    const lines = Array.from({ length: 300 }, (_, i) => `שורה ${i} `.repeat(4).trim());
    const parts = splitText(lines.join("\n"), 1000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join("\n").split("\n")).toEqual(lines);
  });
  it("hard-cuts text with no break points", () => {
    const parts = splitText("א".repeat(2500), 1000);
    expect(parts.map((p) => p.length)).toEqual([1000, 1000, 500]);
  });
});
