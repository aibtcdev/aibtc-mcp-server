import { describe, expect, it, vi } from "vitest";
import { main } from "../../src/yield-hunter/index.js";

describe("yield-hunter --interval", () => {
  it("rejects intervals exceeding Node's 32-bit timer limit", async () => {
    await expect(main(["help", "--interval=2147484"])).rejects.toThrow(
      /--interval must be a whole number of seconds between 60 and 2147483/
    );
  });

  it("accepts the maximum 32-bit safe interval", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(main(["help", "--interval=2147483"])).resolves.toBeUndefined();
    } finally {
      logSpy.mockRestore();
    }
  });
});
