import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockStatus } = vi.hoisted(() => ({ mockStatus: vi.fn() }));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({ getTransactionStatus: mockStatus }),
}));

import { confirmedTxResponse, waitForTxOutcome } from "../../src/services/tx-outcome.js";

const TXID = "a".repeat(64);

describe("confirmedTxResponse", () => {
  beforeEach(() => {
    mockStatus.mockReset();
  });

  it("returns an error when the transaction aborts on-chain", async () => {
    mockStatus
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({ status: "abort_by_response", block_height: 9, tx_result: { repr: "(err u1001)" } });
    vi.useFakeTimers();
    const pending = confirmedTxResponse(TXID, { success: true, message: "submitted" });
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await pending;
    vi.useRealTimers();
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/failed on-chain: abort_by_response \(err u1001\)/);
  });

  it("reports success only once mined", async () => {
    mockStatus.mockResolvedValueOnce({ status: "success", block_height: 10, tx_result: { repr: "(ok true)" } });
    const res = await confirmedTxResponse(TXID, { agentId: 5 });
    const body = JSON.parse(res.content[0].text);
    expect(body).toMatchObject({ success: true, confirmed: true, txid: TXID, agentId: 5, result: "(ok true)" });
  });

  it("returns an unconfirmed result without success when still pending at the timeout", async () => {
    mockStatus.mockResolvedValue({ status: "pending" });
    vi.useFakeTimers();
    const pending = confirmedTxResponse(TXID, { success: true });
    await vi.advanceTimersByTimeAsync(100_000);
    const res = await pending;
    vi.useRealTimers();
    const body = JSON.parse(res.content[0].text);
    expect(res.isError).toBeUndefined();
    expect(body.confirmed).toBe(false);
    expect(body.success).toBeUndefined();
    expect(body.txStatus).toBe("pending");
  });

  it("keeps polling after a failed status read", async () => {
    mockStatus
      .mockRejectedValueOnce(new Error("Hiro API 503"))
      .mockResolvedValueOnce({ status: "success", block_height: 11, tx_result: { repr: "(ok true)" } });
    vi.useFakeTimers();
    const pending = waitForTxOutcome(TXID);
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;
    vi.useRealTimers();
    expect(outcome.status).toBe("success");
  });

  it("reports an unconfirmed result with the read error when every read fails", async () => {
    mockStatus.mockRejectedValue(new Error("Hiro API 503"));
    vi.useFakeTimers();
    const pending = confirmedTxResponse(TXID, {});
    await vi.advanceTimersByTimeAsync(100_000);
    const res = await pending;
    vi.useRealTimers();
    const body = JSON.parse(res.content[0].text);
    expect(res.isError).toBeUndefined();
    expect(body).toMatchObject({ confirmed: false, txStatus: "unknown", statusReadError: "Hiro API 503" });
  });

  it("stops at the deadline when a status read hangs", async () => {
    mockStatus.mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();
    const pending = waitForTxOutcome(TXID, 10_000, 3_000);
    await vi.advanceTimersByTimeAsync(10_001);
    const outcome = await pending;
    vi.useRealTimers();
    expect(outcome.status).toBe("unknown");
  });
});
