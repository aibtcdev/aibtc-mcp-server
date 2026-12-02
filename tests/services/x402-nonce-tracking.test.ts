import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Regression test for #806: the x402 payment path bypassed the local nonce
 * tracker.
 *
 * `makeContractCall` / `makeSTXTokenTransfer` were called from
 * `x402.service.ts` without a `nonce`, so the builders fetched the raw chain
 * nonce. That ignores reservations made by other builder paths
 * (`getNextNonce`), so a regular transfer followed by an x402 payment could
 * reuse a nonce and the facilitator would reject it with
 * `sender_nonce_duplicate`.
 *
 * These tests pin the contract: both builders receive a nonce sourced from the
 * tracker, and once the signed payment is sent its nonce is recorded as used
 * unless the endpoint explicitly rejects the payment.
 */

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return {
    ...actual,
    getSpendLimiter: () => ({ reserve: vi.fn(async () => ({ id: "r" })), release: vi.fn() }),
  };
});

vi.mock("../../src/utils/fee.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/fee.js")>();
  return { ...actual, resolveDefaultFee: async () => 3_000n };
});

const mockMakeContractCall = vi.fn();
const mockMakeSTXTokenTransfer = vi.fn();
const mockGetNextNonce = vi.fn();
const mockRecordNonceUsed = vi.fn();
const mockGetHiroApi = vi.fn();
const mockGetBalance = vi.fn();
const mockGetStxBalance = vi.fn();
const mockGetMempoolFees = vi.fn();
const mockGetActiveAccount = vi.fn();

vi.mock("@stacks/transactions", async (orig) => {
  const actual = await orig<typeof import("@stacks/transactions")>();
  return {
    ...actual,
    makeContractCall: (...args: unknown[]) => mockMakeContractCall(...args),
    makeSTXTokenTransfer: (...args: unknown[]) => mockMakeSTXTokenTransfer(...args),
  };
});

vi.mock("../../src/transactions/builder.js", () => ({
  getNextNonce: (...args: unknown[]) => mockGetNextNonce(...args),
}));

vi.mock("../../src/services/nonce-tracker.js", () => ({
  recordNonceUsed: (...args: unknown[]) => mockRecordNonceUsed(...args),
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: (...args: unknown[]) => mockGetHiroApi(...args),
}));

vi.mock("../../src/services/sbtc.service.js", () => ({
  getSbtcService: () => ({ getBalance: mockGetBalance }),
}));

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({ getActiveAccount: mockGetActiveAccount }),
}));

const { createApiClient } = await import("../../src/services/x402.service.js");

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  privateKey: "0".repeat(64),
  network: "mainnet" as const,
};

const PAY_TO = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const TRACKED_NONCE = 42n;
const TXID = "ab".repeat(32);
const SETTLED_TXID = "cd".repeat(32);
const SPONSOR = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";

/** A 402 response advertising one payable option, then a plain 200. */
function paymentRequired(asset: string, amount: string, extra: Record<string, unknown> = {}) {
  return {
    x402Version: 2,
    error: "payment required",
    resource: { url: "https://example.test/paid", description: "t", mimeType: "application/json" },
    accepts: [
      {
        scheme: "exact",
        network: "stacks:1",
        asset,
        amount,
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        extra,
      },
    ],
  };
}

describe("x402 payment nonce tracking (#806)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveAccount.mockResolvedValue(ACCOUNT);
    mockGetNextNonce.mockResolvedValue(TRACKED_NONCE);
    mockRecordNonceUsed.mockResolvedValue(undefined);
    mockGetHiroApi.mockReturnValue({
      getStxBalance: mockGetStxBalance,
      getMempoolFees: mockGetMempoolFees,
      getNonceInfo: vi.fn().mockResolvedValue({ possible_next_nonce: 42 }),
      getTransactionStatus: vi.fn(),
    });
    mockGetStxBalance.mockResolvedValue({ balance: "1000000000" });
    mockGetBalance.mockResolvedValue({ balance: "100000000", balanceSats: "100000000" });
    mockGetMempoolFees.mockResolvedValue({
      all: { no_priority: 0, low_priority: 1000, medium_priority: 5000, high_priority: 10000 },
      token_transfer: { no_priority: 0, low_priority: 500, medium_priority: 2500, high_priority: 5000 },
      contract_call: { no_priority: 0, low_priority: 2000, medium_priority: 8000, high_priority: 15000 },
    });
    mockMakeSTXTokenTransfer.mockResolvedValue({ serialize: () => "010203", txid: () => TXID });
    mockMakeContractCall.mockResolvedValue({ serialize: () => "040506", txid: () => TXID });
  });

type Retry = "ok" | "rejected" | "rejected-settled" | "paid-402" | "timeout";

  /** Build a client whose first call 402s; the paid retry then behaves as `retry`. */
  async function paidClient(
    asset: string,
    amount: string,
    retry: Retry = "ok",
    opts: { extra?: Record<string, unknown>; settledTxid?: string } = {}
  ) {
    let calls = 0;
    const client = await createApiClient("https://example.test");
    const required = paymentRequired(asset, amount, opts.extra);
    // Replace the adapter: first call 402s, then the paid retry.
    client.defaults.adapter = async (config) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error("payment required") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 402,
          statusText: "Payment Required",
          headers: {
            "content-type": "application/json",
            // The interceptor decodes requirements from this base64 header.
            "payment-required": Buffer.from(JSON.stringify(required)).toString("base64"),
          },
          data: required,
          config,
        };
        throw err;
      }
      if (retry === "timeout") {
        const err = new Error("timeout of 120000ms exceeded") as Error & {
          code: string;
          config: unknown;
        };
        err.code = "ECONNABORTED";
        err.config = config;
        throw err;
      }
      if (retry === "paid-402") {
        // The endpoint 402s again after payment, but its body names the tx.
        const err = new Error("payment required") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 402,
          statusText: "Payment Required",
          headers: {},
          data: { error: "payment required", transaction: SETTLED_TXID },
          config,
        };
        throw err;
      }
      if (retry === "rejected" || retry === "rejected-settled") {
        const err = new Error("payment rejected") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 400,
          statusText: "Bad Request",
          headers:
            retry === "rejected-settled"
              ? {
                  "payment-response": Buffer.from(
                    JSON.stringify({ success: true, transaction: SETTLED_TXID })
                  ).toString("base64"),
                }
              : {},
          data: { error: "invalid_payment" },
          config,
        };
        throw err;
      }
      return {
        data: { ok: true },
        status: 200,
        statusText: "OK",
        headers: opts.settledTxid
          ? {
              "payment-response": Buffer.from(
                JSON.stringify({ success: true, transaction: opts.settledTxid })
              ).toString("base64"),
            }
          : {},
        config,
      };
    };
    return client;
  }

  /** Drive one successful 402 round trip. */
  async function payOnce(asset: string, amount: string) {
    const client = await paidClient(asset, amount);
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
  }

  it("passes a tracker-sourced nonce to makeSTXTokenTransfer", async () => {
    await payOnce("STX", "1000");

    expect(mockMakeSTXTokenTransfer).toHaveBeenCalledTimes(1);
    const args = mockMakeSTXTokenTransfer.mock.calls[0][0] as { nonce?: bigint };
    expect(args.nonce).toBe(TRACKED_NONCE);
  });

  it("passes a tracker-sourced nonce to makeContractCall for sBTC", async () => {
    await payOnce(
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
      "1000"
    );

    expect(mockMakeContractCall).toHaveBeenCalledTimes(1);
    const args = mockMakeContractCall.mock.calls[0][0] as { nonce?: bigint };
    expect(args.nonce).toBe(TRACKED_NONCE);
  });

  it("reserves the nonce from the tracker rather than re-reading the chain", async () => {
    await payOnce("STX", "1000");
    expect(mockGetNextNonce).toHaveBeenCalledWith(ACCOUNT.address, ACCOUNT.network);
  });

  it("records the nonce with the signed txid once the paid request succeeds", async () => {
    await payOnce("STX", "1000");
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, TXID);
  });

  it("records a sponsored payment with the settlement txid, not the pre-sponsor one", async () => {
    const client = await paidClient("STX", "1000", "ok", {
      extra: { feePayer: SPONSOR },
      settledTxid: SETTLED_TXID,
    });
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("records a sponsored payment with an empty txid when no settlement header is returned", async () => {
    const client = await paidClient("STX", "1000", "ok", { extra: { feePayer: SPONSOR } });
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, "");
  });

  it("records the nonce when the paid request times out", async () => {
    const client = await paidClient("STX", "1000", "timeout");
    await expect(client.get("/paid")).rejects.toThrow(/timeout/);
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, TXID);
  });

  it("does not record the nonce when the endpoint explicitly rejects the payment", async () => {
    const client = await paidClient("STX", "1000", "rejected");
    await expect(client.get("/paid")).rejects.toThrow(/payment rejected/);
    expect(mockMakeSTXTokenTransfer).toHaveBeenCalledTimes(1);
    expect(mockRecordNonceUsed).not.toHaveBeenCalled();
  });

  it("records the nonce when a 4xx carries a payment-response settlement", async () => {
    const client = await paidClient("STX", "1000", "rejected-settled");
    await expect(client.get("/paid")).rejects.toThrow(/payment rejected/);
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("records the nonce when a post-payment 402 body names the transaction", async () => {
    const client = await paidClient("STX", "1000", "paid-402");
    await expect(client.get("/paid")).rejects.toThrow();
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("still returns the paid response when recording the nonce fails", async () => {
    mockRecordNonceUsed.mockRejectedValue(new Error("disk full"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await payOnce("STX", "1000");
    expect(mockRecordNonceUsed).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
