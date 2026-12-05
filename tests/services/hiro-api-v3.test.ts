import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HiroApiService, getHiroApi } from "../../src/services/hiro-api.js";
import { Network } from "../../src/config/networks.js";

describe("HiroApiService - v3 migration", () => {
  const TEST_ADDRESS = "SP1QEQ514E483BTC92PW56C1TB69FN8CP8FAFJGXW";
  let client: HiroApiService;

  beforeEach(() => {
    client = getHiroApi("mainnet");
  });

  describe("getStxBalance - v3 endpoint", () => {
    it("should fetch STX balance from v3 endpoint", async () => {
      const balance = await client.getStxBalance(TEST_ADDRESS);
      expect(balance).toBeDefined();
      expect(balance.balance).toBeDefined();
      expect(typeof balance.balance).toBe("string");
      expect(parseInt(balance.balance, 10)).toBeGreaterThanOrEqual(0);
      // Verify v3 fields are present
      expect(balance.estimated_balance).toBeDefined();
      expect(balance.pending_balance_inbound).toBeDefined();
      expect(balance.pending_balance_outbound).toBeDefined();
      expect(balance.total_fees_sent).toBeDefined();
    });
  });

  describe("getAccountBalances - v3 endpoints (stx + ft paginated)", () => {
    it("should fetch combined STX and FT balances from v3 endpoints", async () => {
      const balances = await client.getAccountBalances(TEST_ADDRESS);
      expect(balances).toBeDefined();
      expect(balances.stx).toBeDefined();
      expect(balances.stx.balance).toBeDefined();
      expect(balances.fungible_tokens).toBeDefined();
      // Should have FT data (even if empty object)
      expect(typeof balances.fungible_tokens).toBe("object");
    });

    it("should include sBTC token if present", async () => {
      const balances = await client.getAccountBalances(TEST_ADDRESS);
      const sbtcKey = Object.keys(balances.fungible_tokens).find(k => 
        k.toLowerCase().includes("sbtc")
      );
      if (sbtcKey) {
        expect(balances.fungible_tokens[sbtcKey].balance).toBeDefined();
      }
    });
  });

  describe("getAccountTransactions - v3 endpoint", () => {
    it("should fetch transactions from v3 endpoint with correct structure", async () => {
      const txs = await client.getAccountTransactions(TEST_ADDRESS, { limit: 10 });
      expect(txs).toBeDefined();
      expect(txs.total).toBeDefined();
      expect(txs.limit).toBeDefined();
      expect(txs.offset).toBeDefined();
      expect(Array.isArray(txs.results)).toBe(true);
    });

    it("should return v1-compatible Transaction objects", async () => {
      const txs = await client.getAccountTransactions(TEST_ADDRESS, { limit: 5 });
      for (const tx of txs.results) {
        expect(tx.tx_id).toBeDefined();
        expect(typeof tx.nonce).toBe("number");
        expect(tx.fee_rate).toBeDefined();
        expect(tx.sender_address).toBeDefined();
        expect(typeof tx.sponsored).toBe("boolean");
        expect(tx.post_condition_mode).toBeDefined();
        expect(Array.isArray(tx.post_conditions)).toBe(true);
        expect(tx.tx_status).toBeDefined();
        expect(tx.tx_type).toBeDefined();
      }
    });

    it("should support type filtering", async () => {
      const txs = await client.getAccountTransactions(TEST_ADDRESS, { 
        limit: 5, 
        type: ["token_transfer"] 
      });
      expect(txs).toBeDefined();
      expect(Array.isArray(txs.results)).toBe(true);
    });
  });

  describe("getNonceInfo - v3 endpoint", () => {
    it("should fetch nonce info from v3 endpoint", async () => {
      const nonceInfo = await client.getNonceInfo(TEST_ADDRESS);
      expect(nonceInfo).toBeDefined();
      expect(typeof nonceInfo.possible_next_nonce).toBe("number");
      expect(nonceInfo.possible_next_nonce).toBeGreaterThanOrEqual(0);
      expect(Array.isArray(nonceInfo.detected_missing_nonces)).toBe(true);
      expect(Array.isArray(nonceInfo.detected_mempool_nonces)).toBe(true);
    });
  });

  describe("getAccountNonce - v3 endpoint", () => {
    it("should return next nonce from v3", async () => {
      const nonce = await client.getAccountNonce(TEST_ADDRESS);
      expect(typeof nonce).toBe("number");
      expect(nonce).toBeGreaterThanOrEqual(0);
    });
  });

  describe("getStackerInfo - v1 endpoint (not yet migrated)", () => {
    it("should still fetch stx_inbound from v1 endpoint", async () => {
      const info = await client.getStackerInfo(TEST_ADDRESS);
      expect(info).toBeDefined();
      expect(info.limit).toBeDefined();
      expect(info.total).toBeDefined();
      expect(Array.isArray(info.results)).toBe(true);
    });
  });

  describe("getHiroApi factory", () => {
    it("should return singleton instance per network", () => {
      const client1 = getHiroApi("mainnet");
      const client2 = getHiroApi("mainnet");
      expect(client1).toBe(client2);
    });

    it("should return different instances for different networks", () => {
      const mainnet = getHiroApi("mainnet");
      const testnet = getHiroApi("testnet");
      expect(mainnet).not.toBe(testnet);
    });
  });
});