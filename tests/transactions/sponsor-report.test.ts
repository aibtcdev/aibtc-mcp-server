import { describe, it, expect } from "vitest";
import { sponsorReport } from "../../src/transactions/sponsor-builder.js";

describe("sponsorReport", () => {
  it("reports nothing for a direct (unsponsored) request", () => {
    expect(sponsorReport(false, { txid: "a", rawTx: "b" })).toEqual({});
  });
  it("reports sponsored when the relay took it", () => {
    expect(sponsorReport(true, { txid: "a", rawTx: "b" })).toEqual({ sponsored: true });
  });
  it("reports the self-paid fallback and its reason", () => {
    expect(
      sponsorReport(true, { txid: "a", rawTx: "b", fallback: true, fallbackReason: "relay unhealthy" })
    ).toEqual({ sponsored: false, fallbackReason: "relay unhealthy" });
  });
});
