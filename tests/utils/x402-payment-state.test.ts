import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  classifyCanonicalPaymentStatus,
  extractCanonicalPaymentHints,
  resolveCanonicalPaymentStatus,
} from "../../src/utils/x402-payment-state.js";
import {
  extractPaymentIdFromPaymentSignature,
  extractTxidFromPaymentSignature,
} from "../../src/utils/x402-recovery.js";
import { buildPaymentIdentifierExtension, encodePaymentPayload } from "../../src/utils/x402-protocol.js";
import { emitPaymentLog } from "../../src/utils/x402-payment-logging.js";
import { makeSTXTokenTransfer } from "@stacks/transactions";
import {
  assertNoSenderHold,
  clearSenderHolds,
  recordSenderHold,
  type SenderHoldChain,
} from "../../src/utils/x402-sender-hold.js";

describe("classifyCanonicalPaymentStatus", () => {
  it("keeps queued payments on the same paymentId without rebuild", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_queued",
      status: "queued",
      checkStatusUrl: "https://relay.example/payment/pay_queued",
    });

    expect(decision.action).toBe("poll_same_payment");
    expect(decision.shouldReusePaymentId).toBe(true);
    expect(decision.shouldRebuild).toBe(false);
  });

  it("routes sender nonce failures to rebuild guidance", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_sender",
      status: "failed",
      terminalReason: "sender_nonce_stale",
      retryable: true,
    });

    expect(decision.action).toBe("rebuild_sender");
    expect(decision.shouldRebuild).toBe(true);
    expect(decision.retryable).toBe(true);
  });

  it("waits instead of rebuilding when sender_nonce_duplicate is retryable (#757)", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_dup",
      status: "failed",
      terminalReason: "sender_nonce_duplicate",
      retryable: true,
    });

    expect(decision.action).toBe("wait_sender_pending");
    expect(decision.shouldRebuild).toBe(false);
    expect(decision.retryable).toBe(true);
    expect(decision.summary).toContain("Do not retry yet");
    expect(decision.summary).not.toContain("same nonce, then");
  });

  it("waits when sender_nonce_duplicate carries no retryable flag (#757)", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_dup_unknown",
      status: "failed",
      terminalReason: "sender_nonce_duplicate",
    });

    expect(decision.action).toBe("wait_sender_pending");
    expect(decision.shouldRebuild).toBe(false);
  });

  it("still rebuilds when sender_nonce_duplicate is not retryable (nonce taken or aborted on chain)", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_dup_taken",
      status: "failed",
      terminalReason: "sender_nonce_duplicate",
      retryable: false,
    });

    expect(decision.action).toBe("rebuild_sender");
    expect(decision.shouldRebuild).toBe(true);
  });

  it("keeps relay and sponsor failures in bounded retry or stop buckets", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_relay",
      status: "failed",
      terminalReason: "sponsor_failure",
      retryable: true,
    });

    expect(decision.action).toBe("retry_bounded");
    expect(decision.shouldRebuild).toBe(false);
    expect(decision.retryable).toBe(true);
  });

  it("stops polling replaced identities", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_replaced",
      status: "replaced",
      terminalReason: "superseded",
    });

    expect(decision.action).toBe("stop_replaced");
    expect(decision.shouldStopPollingOldPaymentId).toBe(true);
  });

  it("treats not_found as an expired or gone identity", () => {
    const decision = classifyCanonicalPaymentStatus({
      paymentId: "pay_missing",
      status: "not_found",
      terminalReason: "unknown_payment_identity",
      retryable: false,
    });

    expect(decision.action).toBe("restart_payment");
    expect(decision.shouldStopPollingOldPaymentId).toBe(true);
  });
});

describe("resolveCanonicalPaymentStatus", () => {
  it("extracts canonical checkStatusUrl hints from inbox payloads without inventing inbox-specific URLs", () => {
    const hints = extractCanonicalPaymentHints({
      payload: {
        inbox: {
          paymentId: "pay_canonical_hint",
          paymentStatus: "queued_with_warning",
          checkStatusUrl: "/payment/pay_canonical_hint",
        },
      },
      baseUrl: "https://relay.example/api/inbox/bc1example",
    });

    expect(hints).toMatchObject({
      paymentId: "pay_canonical_hint",
      status: "queued",
      checkStatusUrl: "https://relay.example/payment/pay_canonical_hint",
    });
  });

  it("accepts canonical poll data directly from the payload", async () => {
    const status = await resolveCanonicalPaymentStatus({
      payload: {
        paymentId: "pay_direct",
        status: "mempool",
        checkStatusUrl: "https://relay.example/payment/pay_direct",
      },
    });

    expect(status?.paymentId).toBe("pay_direct");
    expect(status?.status).toBe("mempool");
  });

  it("polls the canonical checkStatusUrl when only paymentId data is embedded", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        paymentId: "pay_polled",
        status: "failed",
        terminalReason: "sender_nonce_gap",
        retryable: true,
      }),
    });

    const onPoll = vi.fn();
    const status = await resolveCanonicalPaymentStatus({
      payload: {
        inbox: {
          paymentId: "pay_polled",
          paymentStatus: "pending",
        },
      },
      fallbackCheckStatusUrl: "https://relay.example/payment/pay_polled",
      fetchImpl: fetchImpl as typeof fetch,
      onPoll,
    });

    expect(fetchImpl).toHaveBeenCalledWith("https://relay.example/payment/pay_polled", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(onPoll).toHaveBeenCalledWith({
      paymentId: "pay_polled",
      checkStatusUrl: "https://relay.example/payment/pay_polled",
      source: "compat_fallback",
    });
    expect(status?.paymentId).toBe("pay_polled");
    expect(status?.status).toBe("failed");
    expect(status?.terminalReason).toBe("sender_nonce_gap");
  });

  it("prefers canonical checkStatusUrl hints over compat fallback synthesis", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        paymentId: "pay_canonical",
        status: "queued",
        checkStatusUrl: "https://relay.example/payment/pay_canonical",
      }),
    });

    const onPoll = vi.fn();
    const status = await resolveCanonicalPaymentStatus({
      payload: {
        inbox: {
          paymentId: "pay_canonical",
          paymentStatus: "queued_with_warning",
          checkStatusUrl: "/payment/pay_canonical",
        },
      },
      baseUrl: "https://relay.example/api/inbox/bc1example",
      fallbackCheckStatusUrl: "https://compat.example/payment/pay_canonical",
      fetchImpl: fetchImpl as typeof fetch,
      onPoll,
    });

    expect(fetchImpl).toHaveBeenCalledWith("https://relay.example/payment/pay_canonical", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(fetchImpl).not.toHaveBeenCalledWith("https://compat.example/payment/pay_canonical", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(onPoll).toHaveBeenCalledWith({
      paymentId: "pay_canonical",
      checkStatusUrl: "https://relay.example/payment/pay_canonical",
      source: "canonical_hint",
    });
    expect(status?.paymentId).toBe("pay_canonical");
    expect(status?.status).toBe("queued");
  });

  it("normalizes relative canonical poll URLs from upstream headers", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        paymentId: "pay_header",
        status: "replaced",
        terminalReason: "superseded",
      }),
    });

    const onPoll = vi.fn();
    const status = await resolveCanonicalPaymentStatus({
      responseHeaders: {
        "x-payment-id": "pay_header",
        "x-payment-status": "pending",
        "x-payment-check-url": "/api/payment-status/pay_header",
      },
      baseUrl: "https://aibtc.com/api/inbox/bc1example",
      fetchImpl: fetchImpl as typeof fetch,
      onPoll,
    });

    expect(fetchImpl).toHaveBeenCalledWith("https://aibtc.com/api/payment-status/pay_header", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(onPoll).toHaveBeenCalledWith({
      paymentId: "pay_header",
      checkStatusUrl: "https://aibtc.com/api/payment-status/pay_header",
      source: "canonical_hint",
    });
    expect(status?.paymentId).toBe("pay_header");
    expect(status?.status).toBe("replaced");
  });

  it("does not synthesize inbox-specific fallback polling for generic endpoints", async () => {
    const fetchImpl = vi.fn();
    const onPoll = vi.fn();

    const status = await resolveCanonicalPaymentStatus({
      payload: {
        paymentId: "pay_generic",
        paymentStatus: "pending",
      },
      fetchImpl: fetchImpl as typeof fetch,
      onPoll,
    });

    expect(status).toMatchObject({
      paymentId: "pay_generic",
      status: "queued",
    });
    expect(status?.checkStatusUrl).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onPoll).not.toHaveBeenCalled();
  });
});

describe("extractPaymentIdFromPaymentSignature", () => {
  it("extracts the relay-owned paymentId from the signed payload", () => {
    const encoded = encodePaymentPayload({
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "stacks:1",
        amount: "100",
        asset: "sbtc",
        payTo: "SP000000000000000000002Q6VF78",
        maxTimeoutSeconds: 60,
      },
      payload: {
        transaction: "0x1234",
      },
      extensions: buildPaymentIdentifierExtension("pay_test_123"),
    });

    expect(extractPaymentIdFromPaymentSignature(encoded)).toBe("pay_test_123");
  });
});

describe("HttpPaymentStatusResponse parsing", () => {
  const noFetch = vi.fn() as unknown as typeof fetch;
  const resolve = (payload: unknown) => resolveCanonicalPaymentStatus({ payload, fetchImpl: noFetch });

  it("strips unknown keys instead of rejecting the body", async () => {
    const status = await resolve({ paymentId: "pay_extra", status: "mempool", lastOccupant: "x", extra: 1 });
    expect(status).toEqual({ paymentId: "pay_extra", status: "mempool" });
  });

  it("rejects an unknown status", async () => {
    expect(await resolve({ paymentId: "pay_bogus", status: "bogus" })).toBeNull();
  });

  it("drops a null terminalReason through the hint fallback", async () => {
    expect(await resolve({ paymentId: "pay_null", status: "failed", terminalReason: null })).toEqual({
      paymentId: "pay_null",
      status: "failed",
    });
  });
});

// Formerly x402-payment-logging.test.ts
describe("x402-payment-logging", () => {
  describe("emitPaymentLog", () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    beforeEach(() => {
      consoleSpy.mockClear();
      delete process.env.DEPLOY_SHA;
    });

    afterEach(() => {
      delete process.env.DEPLOY_SHA;
    });

    it("emits structured shared payment logs with rollout fields", () => {
      process.env.DEPLOY_SHA = "abc123";

      emitPaymentLog("payment.retry_decision", {
        tool: "send_inbox_message",
        paymentId: "pay_test_123",
        status: "failed",
        terminalReason: "sender_nonce_stale",
        action: "rebuild_sender",
        checkStatusUrl: "https://aibtc.com/api/payment-status/pay_test_123",
        compatShimUsed: true,
      });

      expect(consoleSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(String(consoleSpy.mock.calls[0]?.[0])) as Record<string, unknown>;

      expect(payload).toMatchObject({
        event: "payment.retry_decision",
        service: "aibtc-mcp-server",
        tool: "send_inbox_message",
        paymentId: "pay_test_123",
        status: "failed",
        terminalReason: "sender_nonce_stale",
        action: "rebuild_sender",
        checkStatusUrl_present: true,
        compat_shim_used: true,
        repo_version: expect.any(String),
        deploy_sha: "abc123",
      });
    });
  });
});

// Formerly x402-recovery-txid.test.ts
describe("x402-recovery-txid", () => {
  // Throwaway key: deterministic, never funded.
  const SENDER_KEY = "edf9aee84d9b7abc145504dde6726c64f369d37ee34ded868fabd876c26570bc01";
  const RECIPIENT = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";

  async function signed(sponsored: boolean) {
    const tx = await makeSTXTokenTransfer({
      recipient: RECIPIENT,
      amount: 1n,
      senderKey: SENDER_KEY,
      network: "mainnet",
      nonce: 0n,
      fee: sponsored ? 0n : 3000n,
      sponsored,
    });
    const header = encodePaymentPayload({
      x402Version: 2,
      accepted: {
        scheme: "exact",
        network: "stacks:1",
        amount: "1",
        asset: "STX",
        payTo: RECIPIENT,
        maxTimeoutSeconds: 300,
      },
      payload: { transaction: tx.serialize() },
    });
    return { tx, header };
  }

  describe("extractTxidFromPaymentSignature", () => {
    it("returns the txid of a self-paid payment", async () => {
      const { tx, header } = await signed(false);
      expect(extractTxidFromPaymentSignature(header)).toBe(tx.txid());
    });

    it("returns null for a sponsored payment, whose txid the relay assigns when it sponsors", async () => {
      const { header } = await signed(true);
      expect(extractTxidFromPaymentSignature(header)).toBeNull();
    });
  });
});

// Formerly x402-sender-hold.test.ts
describe("x402-sender-hold", () => {
  const ADDRESS = "SP000000000000000000002Q6VF78";

  function chain(opts: { pending: boolean; txStatus?: string }): SenderHoldChain {
    return {
      getNonceInfo: vi.fn().mockResolvedValue({
        last_mempool_tx_nonce: opts.pending ? 8 : null,
        last_executed_tx_nonce: 7,
        detected_mempool_nonces: opts.pending ? [8] : [],
      }),
      getTransactionStatus: vi.fn().mockResolvedValue({ status: opts.txStatus ?? "pending" }),
    };
  }

  describe("x402 sender hold (#757)", () => {
    beforeEach(() => clearSenderHolds());

    it("does nothing without a hold", async () => {
      const c = chain({ pending: true });
      await expect(assertNoSenderHold(ADDRESS, c)).resolves.toBeUndefined();
      expect(c.getNonceInfo).not.toHaveBeenCalled();
    });

    it("refuses while the sender has a pending tx, and keeps the hold", async () => {
      recordSenderHold(ADDRESS, { paymentId: "pay_dup" });
      await expect(assertNoSenderHold(ADDRESS, chain({ pending: true }))).rejects.toThrow(/pay_dup/);
      await expect(assertNoSenderHold(ADDRESS, chain({ pending: true }))).rejects.toThrow(/pending transaction/);
    });

    it("releases once nothing is pending and the held tx did not confirm", async () => {
      recordSenderHold(ADDRESS, { paymentId: "pay_dup", txid: "0xabc" });
      await expect(assertNoSenderHold(ADDRESS, chain({ pending: false, txStatus: "abort_by_response" }))).resolves.toBeUndefined();
      const after = chain({ pending: true });
      await assertNoSenderHold(ADDRESS, after);
      expect(after.getNonceInfo).not.toHaveBeenCalled();
    });

    it("refuses once when the held payment confirmed, then releases", async () => {
      recordSenderHold(ADDRESS, { paymentId: "pay_dup", txid: "0xabc" });
      await expect(assertNoSenderHold(ADDRESS, chain({ pending: false, txStatus: "success" }))).rejects.toThrow(/confirmed on chain/);
      await expect(assertNoSenderHold(ADDRESS, chain({ pending: false, txStatus: "success" }))).resolves.toBeUndefined();
    });

    it("expires after 30 minutes", async () => {
      vi.useFakeTimers();
      try {
        recordSenderHold(ADDRESS, { paymentId: "pay_dup" });
        vi.advanceTimersByTime(30 * 60 * 1000 + 1);
        await expect(assertNoSenderHold(ADDRESS, chain({ pending: true }))).resolves.toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
