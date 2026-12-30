import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../src/config/index.js", () => ({
  getBitflowConfig: vi.fn(() => ({
    apiHost: "https://mock-bitflow-api.test",
    apiKey: undefined,
    readOnlyCallApiHost: "https://mock-readonly.test",
    keeperApiHost: "https://mock-keeper.test",
    keeperApiKey: undefined,
  })),
  BITFLOW_PUBLIC_API: "https://mock-public-api.test",
  BITFLOW_PROVIDER_ADDRESS: "SP1M8KHCJXB3SBRQRDBCG3J3859AA1CN0AWDHN17B",
}));

import { BitflowService, getBitflowService } from "../../src/services/bitflow.service.js";


describe("bitflow.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("ensureMainnet", () => {
    it("should not throw when network is mainnet", () => {
      const service = new BitflowService("mainnet");
      expect(() => (service as any).ensureMainnet()).not.toThrow();
    });

    it("should throw when network is testnet", () => {
      const service = new BitflowService("testnet");
      expect(() => (service as any).ensureMainnet()).toThrow(
        "Bitflow is only available on mainnet"
      );
    });

    it("should reject async calls on testnet", async () => {
      const service = new BitflowService("testnet");
      await expect(service.getAvailableTokens()).rejects.toThrow(
        "Bitflow is only available on mainnet"
      );
    });
  });


  describe("getBitflowService", () => {
    it("should return a BitflowService instance", () => {
      const service = getBitflowService("mainnet");
      expect(service).toBeInstanceOf(BitflowService);
    });

    it("should return same instance for same network on consecutive calls", () => {
      const first = getBitflowService("mainnet");
      const second = getBitflowService("mainnet");
      expect(first).toBe(second);
    });

    it("should return a new instance when network changes", () => {
      const mainnetService = getBitflowService("mainnet");
      const testnetService = getBitflowService("testnet");
      expect(mainnetService).not.toBe(testnetService);
    });

    it("should return a new instance when switching back to previous network", () => {
      const first = getBitflowService("mainnet");
      getBitflowService("testnet");
      const third = getBitflowService("mainnet");
      expect(third).toBeInstanceOf(BitflowService);
      expect(third).not.toBe(first);
    });
  });

  describe("keeper v4 optional fields", () => {
    it("should default actionType to empty string when omitted by sdk.getOrder", async () => {
      const service = new BitflowService("mainnet");
      (service as any).sdk = {
        getOrder: vi.fn().mockResolvedValue({
          order: {
            orderId: "ord-1",
            orderStatus: "orderCreated",
            actionType: undefined,
            actionAmount: "1000",
          },
        }),
      };

      const order = await service.getKeeperOrder("ord-1");
      expect(order).toEqual({
        orderId: "ord-1",
        status: "orderCreated",
        actionType: "",
        actionAmount: "1000",
      });
    });

    it("should return empty arrays when keeperContracts and keeperOrders are undefined", async () => {
      const service = new BitflowService("mainnet");
      (service as any).sdk = {
        getUser: vi.fn().mockResolvedValue({
          user: {
            stacksAddress: "SP1M8KHCJXB3SBRQRDBCG3J3859AA1CN0AWDHN17B",
            keeperContracts: undefined,
            keeperOrders: undefined,
          },
        }),
      };

      const user = await service.getKeeperUser(
        "SP1M8KHCJXB3SBRQRDBCG3J3859AA1CN0AWDHN17B"
      );
      expect(user).toEqual({
        stacksAddress: "SP1M8KHCJXB3SBRQRDBCG3J3859AA1CN0AWDHN17B",
        contracts: [],
        orders: [],
      });
    });
  });
});
