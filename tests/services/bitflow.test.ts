import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.hoisted() creates values BEFORE vi.mock hoisting, so they can be referenced in factory functions.
const { mockSdkMethods, mockCallContract, mockHexToCV, mockCvToJSON } = vi.hoisted(() => ({
  mockSdkMethods: {
    getAvailableTokens: vi.fn(),
    getAllPossibleTokenY: vi.fn(),
    getAllPossibleTokenYRoutes: vi.fn(),
    getQuoteForRoute: vi.fn(),
    getSwapParams: vi.fn(),
    getOrCreateKeeperContract: vi.fn(),
    createOrder: vi.fn(),
    getOrder: vi.fn(),
    cancelOrder: vi.fn(),
    getUser: vi.fn(),
  },
  mockCallContract: vi.fn(),
  mockHexToCV: vi.fn(),
  mockCvToJSON: vi.fn(),
}));

vi.mock("@bitflowlabs/core-sdk", () => {
  class MockBitflowSDK {
    getAvailableTokens = mockSdkMethods.getAvailableTokens;
    getAllPossibleTokenY = mockSdkMethods.getAllPossibleTokenY;
    getAllPossibleTokenYRoutes = mockSdkMethods.getAllPossibleTokenYRoutes;
    getQuoteForRoute = mockSdkMethods.getQuoteForRoute;
    getSwapParams = mockSdkMethods.getSwapParams;
    getOrCreateKeeperContract = mockSdkMethods.getOrCreateKeeperContract;
    createOrder = mockSdkMethods.createOrder;
    getOrder = mockSdkMethods.getOrder;
    cancelOrder = mockSdkMethods.cancelOrder;
    getUser = mockSdkMethods.getUser;
  }
  return {
    BitflowSDK: MockBitflowSDK,
    KeeperType: { MULTI_ACTION_V1: "MULTI_ACTION_V1" },
  };
});

vi.mock("@stacks/transactions", () => ({
  PostConditionMode: { Deny: 2 },
  hexToCV: mockHexToCV,
  cvToJSON: mockCvToJSON,
  privateKeyToPublic: vi.fn(() => "02" + "aa".repeat(32)),
  signMessageHashRsv: vi.fn(() => "bb".repeat(65)),
}));

// Swaps go through the shared builder, which meters post conditions.
vi.mock("../../src/transactions/builder.js", () => ({
  callContract: mockCallContract,
}));

vi.mock("axios", () => ({
  default: {
    get: vi.fn(),
  },
}));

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
});
