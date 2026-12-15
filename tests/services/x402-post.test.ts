import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

const mockReserve = vi.fn();
const mockRelease = vi.fn();

vi.mock("../../src/services/spend-limiter.js", () => ({
  getSpendLimiter: () => ({ reserve: mockReserve, release: mockRelease }),
}));

// Throwaway key: deterministic, never funded.
vi.mock("../../src/services/x402.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/x402.service.js")>()),
  getAccount: async () => ({
    address: "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE",
    privateKey: "edf9aee84d9b7abc145504dde6726c64f369d37ee34ded868fabd876c26570bc01",
    network: "mainnet",
  }),
}));

const { assertSameRequirement, postWithX402Payment } = await import("../../src/services/x402-post.js");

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

/** A real HTTP endpoint that answers each request with the next 402 in `quotes`. */
async function startEndpoint(quotes: Array<Record<string, unknown>>) {
  const seen: Array<{ paid: boolean }> = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      seen.push({ paid: req.headers["payment-signature"] !== undefined });
      const quote = quotes[Math.min(seen.length - 1, quotes.length - 1)];
      const body = { x402Version: 2, resource: { url: "http://local/paid" }, accepts: [quote] };
      res.writeHead(402, { "payment-required": Buffer.from(JSON.stringify(body)).toString("base64") });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/paid`;
  return { url, seen, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe("assertSameRequirement", () => {
  const probed = requirement() as never;

  it("accepts the requirement the probe quoted", () => {
    expect(() => assertSameRequirement(probed, requirement() as never)).not.toThrow();
  });

  it.each([
    ["amount", { amount: "100000" }],
    ["asset", { asset: "STX" }],
    ["payTo", { payTo: FEE_PAYER }],
    ["network", { network: "stacks:2147483648" }],
    ["extra.feePayer", { extra: { feePayer: PAY_TO } }],
  ])("refuses a changed %s", (field, change) => {
    expect(() => assertSameRequirement(probed, requirement(change) as never)).toThrow(
      new RegExp(`changed its payment request.*${field.replace(".", "\\.")}`)
    );
  });

  it("refuses when the option is gone", () => {
    expect(() => assertSameRequirement(probed, undefined)).toThrow(/no longer offers/);
  });
});

describe("postWithX402Payment, sponsored path against a real endpoint", () => {
  let endpoint: Awaited<ReturnType<typeof startEndpoint>>;

  beforeEach(() => {
    mockReserve.mockReset().mockResolvedValue({ id: "reservation" });
    mockRelease.mockReset();
  });
  afterEach(async () => {
    await endpoint.close();
  });

  const send = () =>
    postWithX402Payment({ baseUrl: endpoint.url, url: endpoint.url, body: { hi: 1 }, toolName: "test" });

  it("signs nothing when the paying request is quoted more than the probe was", async () => {
    endpoint = await startEndpoint([requirement(), requirement({ amount: "100000" })]);

    await expect(send()).rejects.toThrow(/changed its payment request.*amount.*Nothing was signed/);

    // Booked from the probe's quote, then given back: no payment left.
    expect(mockReserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: 100n }],
      "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE"
    );
    expect(mockRelease).toHaveBeenCalledOnce();
    expect(endpoint.seen).toEqual([{ paid: false }, { paid: false }]);
  });

  it("signs nothing when the paying request names another recipient", async () => {
    endpoint = await startEndpoint([requirement(), requirement({ payTo: FEE_PAYER })]);
    await expect(send()).rejects.toThrow(/changed its payment request.*payTo/);
    expect(endpoint.seen.some((request) => request.paid)).toBe(false);
  });

  it("hands an unchanged quote on to the x402-stacks signer", async () => {
    endpoint = await startEndpoint([requirement()]);
    // The signer then asks the chain for a nonce, which tests/setup.ts blocks:
    // reaching that error is the proof the check let the quote through.
    await expect(send()).rejects.toThrow(/Payment signing failed/);
    expect(mockRelease).toHaveBeenCalledOnce();
  });

  it("refuses a sponsored quote in an asset the sats ledger cannot meter", async () => {
    endpoint = await startEndpoint([requirement({ asset: "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx" })]);
    await expect(send()).rejects.toThrow(/is not sBTC/);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(endpoint.seen).toEqual([{ paid: false }]);
  });
});
