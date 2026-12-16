import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SpendLimitError } from "../../src/services/spend-limiter.js";

const mockReserve = vi.fn();
const mockRelease = vi.fn();
const mockGetNextNonce = vi.fn();
const mockRecordNonceUsed = vi.fn();

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return {
    ...actual,
    getSpendLimiter: () => ({ reserve: mockReserve, release: mockRelease }),
  };
});

vi.mock("../../src/transactions/builder.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/transactions/builder.js")>();
  return {
    ...actual,
    getNextNonce: (...args: unknown[]) => mockGetNextNonce(...args),
  };
});

vi.mock("../../src/services/nonce-tracker.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/nonce-tracker.js")>();
  return {
    ...actual,
    recordNonceUsed: (...args: unknown[]) => mockRecordNonceUsed(...args),
  };
});

vi.mock("../../src/utils/x402-sender-hold.js", () => ({
  assertNoSenderHold: vi.fn(async () => {}),
  recordSenderHold: vi.fn(),
}));

// Throwaway key: deterministic, never funded.
vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    isUnlocked: () => true,
    getActiveAccount: () => ({
      address: "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE",
      privateKey: "edf9aee84d9b7abc145504dde6726c64f369d37ee34ded868fabd876c26570bc01",
      network: "mainnet",
    }),
  }),
}));

const { postWithX402Payment, paymentWasSent } = await import(
  "../../src/services/x402-post.js"
);

const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const PAY_TO = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const FEE_PAYER = "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP";

function requirement(overrides: Record<string, unknown> = {}) {
  return {
    scheme: "exact",
    network: "stacks:1",
    amount: "100",
    asset: SBTC,
    payTo: PAY_TO,
    maxTimeoutSeconds: 300,
    extra: { feePayer: FEE_PAYER },
    ...overrides,
  };
}

/** Local HTTP server that answers 402 on first POST and 200 once `payment-signature` is sent. */
async function startEndpoint(options: {
  free?: boolean;
  quote?: Record<string, unknown>;
}) {
  const seen: Array<{ paid: boolean }> = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const paid = req.headers["payment-signature"] !== undefined;
      seen.push({ paid });
      if (options.free || paid) {
        const settlement = {
          success: true,
          transaction: "0x" + "ab".repeat(32),
          payer: "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE",
          network: "stacks:1",
        };
        res.writeHead(200, {
          "content-type": "application/json",
          ...(paid && {
            "payment-response": Buffer.from(JSON.stringify(settlement)).toString("base64"),
          }),
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const body = {
        x402Version: 2,
        resource: { url: "http://local/paid" },
        accepts: [options.quote ?? requirement()],
      };
      res.writeHead(402, {
        "payment-required": Buffer.from(JSON.stringify(body)).toString("base64"),
      });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/paid`;
  return { url, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

describe("paymentWasSent", () => {
  it("detects payment-signature on error.config or error.cause.config", () => {
    expect(paymentWasSent({ config: { headers: { "payment-signature": "abc" } } })).toBe(true);
    expect(
      paymentWasSent({ cause: { config: { headers: { "Payment-Signature": "abc" } } } })
    ).toBe(true);
    expect(paymentWasSent({ config: { headers: {} } })).toBe(false);
    expect(paymentWasSent(new Error("network"))).toBe(false);
  });
});

describe("postWithX402Payment unified createApiClient path", () => {
  let endpoint: Awaited<ReturnType<typeof startEndpoint>> | undefined;

  beforeEach(() => {
    endpoint = undefined;
    mockReserve.mockReset().mockResolvedValue({ id: "reservation" });
    mockRelease.mockReset();
    mockGetNextNonce.mockReset().mockResolvedValue(7n);
    mockRecordNonceUsed.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    if (endpoint) await endpoint.close();
  });

  it("returns { paid: false } on a free 2xx response without reserving spend", async () => {
    endpoint = await startEndpoint({ free: true });
    const result = await postWithX402Payment({
      baseUrl: endpoint.url,
      url: endpoint.url,
      body: { hi: 1 },
      toolName: "test",
    });

    expect(result.paid).toBe(false);
    if (!result.paid) {
      expect(result.status).toBe(200);
      expect(result.text).toContain('"ok":true');
    }
    expect(mockReserve).not.toHaveBeenCalled();
    expect(endpoint.seen).toEqual([{ paid: false }]);
  });

  it("handles a sponsored 402 in a single POST flow, calls beforePay once, and returns settlement", async () => {
    const quote = requirement();
    endpoint = await startEndpoint({ quote });
    const beforePay = vi.fn(async () => {});

    const result = await postWithX402Payment({
      baseUrl: endpoint.url,
      url: endpoint.url,
      body: { hi: 1 },
      toolName: "test",
      beforePay,
    });

    expect(beforePay).toHaveBeenCalledOnce();
    expect(beforePay).toHaveBeenCalledWith(quote, true);
    expect(mockReserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: 100n }],
      "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE"
    );
    expect(mockRelease).not.toHaveBeenCalled();
    expect(endpoint.seen).toEqual([{ paid: false }, { paid: true }]);
    expect(result.paid).toBe(true);
    if (result.paid) {
      expect(result.sponsored).toBe(true);
      expect(result.accept).toEqual(quote);
      expect(result.txid).toBe("0x" + "ab".repeat(32));
      expect(result.payer).toBe("SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE");
    }
  });

  it("aborts before reserving spend and preserves custom errors thrown by beforePay", async () => {
    class CustomPrecheckError extends Error {}
    endpoint = await startEndpoint({});

    await expect(
      postWithX402Payment({
        baseUrl: endpoint.url,
        url: endpoint.url,
        body: { hi: 1 },
        toolName: "test",
        beforePay: async () => {
          throw new CustomPrecheckError("insufficient balance");
        },
      })
    ).rejects.toBeInstanceOf(CustomPrecheckError);

    expect(mockReserve).not.toHaveBeenCalled();
    expect(endpoint.seen).toEqual([{ paid: false }]);
  });

  it("surfaces SpendLimitError unchanged and signs nothing", async () => {
    endpoint = await startEndpoint({});
    mockReserve.mockRejectedValueOnce(new SpendLimitError("limit reached", "sats", 100, 0, "day"));

    await expect(
      postWithX402Payment({
        baseUrl: endpoint.url,
        url: endpoint.url,
        body: { hi: 1 },
        toolName: "test",
      })
    ).rejects.toBeInstanceOf(SpendLimitError);

    expect(endpoint.seen).toEqual([{ paid: false }]);
  });

  it("refuses an unsupported asset before calling beforePay or reserve", async () => {
    endpoint = await startEndpoint({
      quote: requirement({ asset: "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx" }),
    });
    const beforePay = vi.fn(async () => {});

    await expect(
      postWithX402Payment({
        baseUrl: endpoint.url,
        url: endpoint.url,
        body: { hi: 1 },
        toolName: "test",
        beforePay,
      })
    ).rejects.toThrow(/No payable asset offered/);

    expect(beforePay).not.toHaveBeenCalled();
    expect(mockReserve).not.toHaveBeenCalled();
    expect(endpoint.seen).toEqual([{ paid: false }]);
  });
});
