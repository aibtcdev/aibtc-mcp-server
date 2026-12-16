import { describe, expect, it } from "vitest";
import { extractCanonicalPaymentHints } from "../../src/utils/x402-payment-state.js";

const hint = (checkStatusUrl: string, baseUrl: string) =>
  extractCanonicalPaymentHints({ payload: { paymentId: "pay_1", checkStatusUrl }, baseUrl }).checkStatusUrl;

describe("payment status URL from the endpoint", () => {
  it("follows https URLs and URLs on the endpoint's origin", () => {
    expect(hint("https://relay.example/status/1", "https://api.example")).toBe("https://relay.example/status/1");
    expect(hint("/status/1", "http://localhost:8787")).toBe("http://localhost:8787/status/1");
  });

  it("does not follow a plain http URL on another origin", () => {
    expect(hint("http://127.0.0.1:9000/admin", "https://api.example")).toBeUndefined();
  });
});
