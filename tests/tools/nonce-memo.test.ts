import { describe, expect, it } from "vitest";
import { memoForReplacement } from "../../src/tools/nonce.tools.js";

const pad = (hex: string) => "0x" + hex.padEnd(68, "0");

describe("memoForReplacement", () => {
  it("drops only the trailing zero padding", () => {
    expect(memoForReplacement(pad(Buffer.from("hi").toString("hex")))).toBe("hi");
    expect(memoForReplacement(pad("610062"))).toBe("a\0b");
  });

  it("refuses a memo that is not UTF-8 instead of changing it", () => {
    expect(() => memoForReplacement(pad("ff"))).toThrow(/not UTF-8/);
  });
});
