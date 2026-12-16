import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A real challenge from api.secretkeylabs.io (GET /v1/runes/840000:3), 1 sat.
const CHALLENGE = 'Payment id="ohZGk9RmfG9T2qfuwG6WU3g0zqgY6XDJnrJLx5aApwI", realm="https://api.secretkeylabs.io", method="lightning", intent="charge", request="eyJhbW91bnQiOiIxIiwiY3VycmVuY3kiOiJzYXQiLCJtZXRob2REZXRhaWxzIjp7Imludm9pY2UiOiJsbmJjMTBuMXA0M2R2cXZwcDVyeXpjaHdweXF4MHJzbnZ5bWQzbDk4NWdmdmN3eDNkdHd1ZzJ2M2d2MnhsdGp3ZGFoeTBxc3A1ZnE0Y2N3MnUwaG02MDJ2d2tqOGhzNGZ5NHFuOHl4ZDBjM2h6ZTB0d3R5NDhoeHdoNnZqc3hxOXowcmdxbnA0cXZ5bmRlYXF6bWFuN2g4OThqeG05OGR6a20wbWxyc3gzNnM5M3NtcnVyN2gwYXp5eXV4YzVyempxMjVjYXJ6ZXBnZDR2cXN5bjQ0anJrODVlenJwanU5Mnh5cms5YXB3NGNkamg2eXJ3dDVqZ3FxcXFydDQ5bG10Y3FxcXFxcXFxcXFxODZxcTlxY3F6cHVkcXE5cXl5c3NxaDRwZ3huczZ0ZzN4NTRseThhODhudGV4bGFnbjJ5NHA4bTRlNDR4cmpucGt6dW54ajJybm1xdmx4bjM3bXgyeDA2cjd1bnJtY3AwcTQ5NDI2eGZuenBxZ2dyOWZ3ZmQ2ZXd2enRrc3BsMGZqaHUiLCJuZXR3b3JrIjoibWFpbm5ldCIsInBheW1lbnRIYXNoIjoiMTkwNThiYjgyNDAxOWUzODRkODRkYjYzZjI5ZTg4NGIzMGUzNDVhYjc3MTBhNjQ1MGM1MWJlYjkzOWJkYjkxZSJ9fQ", description="Rune info", expires="2026-12-07T13:14:32.065Z", opaque="eyJyb3V0ZSI6Ii92MS9ydW5lcy86aWRlbnRpZmllciJ9"';

const mockPayInvoice = vi.fn();
let providerLocked = false;
vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({
    getProvider: () => (providerLocked ? null : { payInvoice: mockPayInvoice }),
  }),
}));
vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getActiveAccount: () => ({ address: "SP000000000000000000002Q6VF78" }),
    isUnlocked: () => true,
  }),
}));
let decodeOverride: number | null = null;
vi.mock("../../src/services/x402.service.js", async (orig) => {
  const real = await orig<typeof import("../../src/services/x402.service.js")>();
  return {
    ...real,
    decodeL402Invoice: (inv: string) =>
      decodeOverride !== null ? { amountSats: decodeOverride } : real.decodeL402Invoice(inv),
  };
});
const mockReserve = vi.fn();
const mockRelease = vi.fn();
vi.mock("../../src/services/spend-limiter.js", () => ({
  getSpendLimiter: () => ({ reserve: mockReserve, release: mockRelease }),
}));

const { xverseGet, parseMppLightningChallenge, buildMppCredential, XVERSE_MAX_FEE_SATS } =
  await import("../../src/services/xverse-api.js");
const { LightningProviderClosedError } = await import("../../src/services/lightning/provider.js");

const PREIMAGE = "ab".repeat(32);

function res402(header = CHALLENGE) {
  return new Response('{"status":402}', { status: 402, headers: { "www-authenticate": header } });
}
function resOk(body: unknown = { runeId: "840000:3" }) {
  return new Response(JSON.stringify(body), { status: 200 });
}
function decodeCredential(header: string) {
  return JSON.parse(Buffer.from(header.slice("Payment ".length), "base64url").toString("utf8"));
}
function headersOf(call: unknown[]): Record<string, string> {
  return ((call[1] as RequestInit | undefined)?.headers ?? {}) as Record<string, string>;
}

describe("parseMppLightningChallenge", () => {
  it("reads every param and the invoice from a live Xverse challenge", () => {
    const c = parseMppLightningChallenge(CHALLENGE)!;
    expect(c.params.method).toBe("lightning");
    expect(c.params.intent).toBe("charge");
    expect(c.params.realm).toBe("https://api.secretkeylabs.io");
    expect(Object.keys(c.params).sort()).toEqual(
      ["description", "expires", "id", "intent", "method", "opaque", "realm", "request"]
    );
    expect(c.invoice.startsWith("lnbc10n1")).toBe(true);
  });

  it("reads only the first challenge when the header carries two", () => {
    const second = 'Payment id="other", method="tempo", intent="session", request="e30"';
    const c = parseMppLightningChallenge(`${CHALLENGE}, ${second}`)!;
    expect(c.params.id).toBe(parseMppLightningChallenge(CHALLENGE)!.params.id);
    expect(c.params.method).toBe("lightning");
  });

  it("returns null for other schemes, methods and intents", () => {
    expect(parseMppLightningChallenge(null)).toBeNull();
    expect(parseMppLightningChallenge('L402 macaroon="m", invoice="lnbc1"')).toBeNull();
    expect(parseMppLightningChallenge(CHALLENGE.replace('method="lightning"', 'method="tempo"'))).toBeNull();
    expect(parseMppLightningChallenge(CHALLENGE.replace('intent="charge"', 'intent="session"'))).toBeNull();
  });

  it("credential echoes every param with opaque decoded (the form Xverse accepts)", () => {
    const c = parseMppLightningChallenge(CHALLENGE)!;
    const header = buildMppCredential(c, PREIMAGE);
    expect(header.startsWith("Payment ")).toBe(true);
    expect(header).not.toContain("=");
    const decoded = decodeCredential(header);
    expect(decoded).toEqual({
      challenge: { ...c.params, opaque: { route: "/v1/runes/:identifier" } },
      payload: { preimage: PREIMAGE },
    });
  });

  it("credential keeps opaque as the raw string in the spec form", () => {
    const c = parseMppLightningChallenge(CHALLENGE)!;
    expect(decodeCredential(buildMppCredential(c, PREIMAGE, "string"))).toEqual({
      challenge: c.params,
      payload: { preimage: PREIMAGE },
    });
  });

  it("credential echoes an opaque that is not base64url JSON unchanged", () => {
    const c = parseMppLightningChallenge(CHALLENGE.replace(/opaque="[^"]*"/, 'opaque="not-json"'))!;
    expect(decodeCredential(buildMppCredential(c, PREIMAGE)).challenge.opaque).toBe("not-json");
  });
});

describe("xverseGet", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    providerLocked = false;
    decodeOverride = null;
    delete process.env.XVERSE_API_KEY;
    mockReserve.mockResolvedValue({ addr: "a", day: "d", spends: [] });
    mockPayInvoice.mockResolvedValue({ preimage: PREIMAGE, feesPaid: 0 });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.XVERSE_API_KEY;
  });

  it("refuses off mainnet without a request", async () => {
    await expect(xverseGet("/v1/runes/x", "testnet")).rejects.toThrow(/mainnet only/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends XVERSE_API_KEY as x-api-key and never pays", async () => {
    process.env.XVERSE_API_KEY = "k1";
    fetchMock.mockResolvedValueOnce(resOk());
    const r = await xverseGet("/v1/runes/840000:3", "mainnet");
    expect(r).toEqual({ data: { runeId: "840000:3" } });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.secretkeylabs.io/v1/runes/840000:3");
    expect(headersOf(fetchMock.mock.calls[0])["x-api-key"]).toBe("k1");
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });

  it("explains a rejected key instead of paying", async () => {
    process.env.XVERSE_API_KEY = "bad";
    fetchMock.mockResolvedValueOnce(new Response('{"message":"Forbidden"}', { status: 403 }));
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/rejected XVERSE_API_KEY \(403\)/);
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });

  it("without a key pays the 1-sat invoice, books it first, and retries with the credential", async () => {
    fetchMock.mockResolvedValueOnce(res402()).mockResolvedValueOnce(resOk());
    const r = await xverseGet("/v1/runes/840000:3", "mainnet");
    expect(r.payment).toEqual({ amountSats: 1, feesPaidSats: 0 });
    expect(mockReserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: BigInt(1 + XVERSE_MAX_FEE_SATS) }],
      "SP000000000000000000002Q6VF78"
    );
    expect(mockReserve.mock.invocationCallOrder[0]).toBeLessThan(mockPayInvoice.mock.invocationCallOrder[0]);
    expect(mockPayInvoice).toHaveBeenCalledWith(expect.stringMatching(/^lnbc10n1/), XVERSE_MAX_FEE_SATS);
    const auth = headersOf(fetchMock.mock.calls[1]).Authorization;
    const cred = JSON.parse(Buffer.from(auth.slice(8), "base64url").toString("utf8"));
    expect(cred.payload).toEqual({ preimage: PREIMAGE });
    expect(cred.challenge.id).toBe(parseMppLightningChallenge(CHALLENGE)!.params.id);
    expect(cred.challenge.opaque).toEqual({ route: "/v1/runes/:identifier" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it("resends with the spec opaque form when the server calls the credential malformed", async () => {
    const malformed = new Response(
      JSON.stringify({ type: "https://paymentauth.org/problems/malformed-credential", status: 402 }),
      { status: 402, headers: { "content-type": "application/problem+json" } }
    );
    fetchMock.mockResolvedValueOnce(res402()).mockResolvedValueOnce(malformed).mockResolvedValueOnce(resOk());
    const r = await xverseGet("/v1/runes/840000:3", "mainnet");
    expect(r.data).toEqual({ runeId: "840000:3" });
    expect(mockPayInvoice).toHaveBeenCalledTimes(1);
    const second = decodeCredential(headersOf(fetchMock.mock.calls[2]).Authorization);
    expect(second.challenge.opaque).toBe("eyJyb3V0ZSI6Ii92MS9ydW5lcy86aWRlbnRpZmllciJ9");
    expect(second.payload).toEqual({ preimage: PREIMAGE });
  });

  it("does not resend on a 402 that is not a malformed credential", async () => {
    const invalid = new Response(
      JSON.stringify({ type: "https://paymentauth.org/problems/invalid-challenge", status: 402 }),
      { status: 402 }
    );
    fetchMock.mockResolvedValueOnce(res402()).mockResolvedValueOnce(invalid);
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/refused the paid request \(402\).*invalid-challenge/s);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("points to a key or Lightning unlock when neither is available", async () => {
    providerLocked = true;
    fetchMock.mockResolvedValueOnce(res402());
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/XVERSE_API_KEY.*lightning_unlock/s);
    expect(mockReserve).not.toHaveBeenCalled();
  });

  it("refuses an invoice above the per-call cap", async () => {
    decodeOverride = 2500;
    fetchMock.mockResolvedValueOnce(res402());
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/refusing to pay/);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });

  it("keeps the booking when the payment throws (it may have routed)", async () => {
    fetchMock.mockResolvedValueOnce(res402());
    mockPayInvoice.mockRejectedValueOnce(new Error("route timeout"));
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/payment failed: route timeout/);
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it("releases the booking when the wallet closed before sending", async () => {
    fetchMock.mockResolvedValueOnce(res402());
    mockPayInvoice.mockRejectedValueOnce(new LightningProviderClosedError());
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/payment failed/);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("says the sat was paid when the retry is refused", async () => {
    fetchMock.mockResolvedValueOnce(res402()).mockResolvedValueOnce(new Response("nope", { status: 403 }));
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/refused the paid request \(403\) after 1 sat/);
  });

  it("surfaces a non-402 error as is", async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"message":"Rune not found"}', { status: 404 }));
    await expect(xverseGet("/v1/runes/x", "mainnet")).rejects.toThrow(/Xverse API error \(404\).*Rune not found/);
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });
});
