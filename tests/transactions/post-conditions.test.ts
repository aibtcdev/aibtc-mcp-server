import { describe, expect, it } from "vitest";
import { uintCV } from "@stacks/transactions";
import {
  createStxPostCondition,
  createContractStxPostCondition,
  createFungiblePostCondition,
  createContractFungiblePostCondition,
  createNftSendPostCondition,
  createNftNotSendPostCondition,
} from "../../src/transactions/post-conditions.js";

const SENDER = "SP000000000000000000002Q6VF78";
const SENDER_CONTRACT = "SP000000000000000000002Q6VF78.my-vault";
const TOKEN_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const NFT_CONTRACT = "SP2KAF9RF86PVX3NEE27DFV1CQX0T4WGR41X3S45C.bitcoin-monkeys";

describe("post-conditions helpers", () => {
  describe("createStxPostCondition", () => {
    it.each([
      ["eq", "eq"],
      ["gt", "gt"],
      ["gte", "gte"],
      ["lt", "lt"],
      ["lte", "lte"],
    ] as const)("maps conditionCode '%s'", (code, expected) => {
      const pc = createStxPostCondition(SENDER, code, 1_500n) as {
        type: string;
        address: string;
        condition: string;
        amount: string | bigint;
      };
      expect(pc.type).toBe("stx-postcondition");
      expect(pc.address).toBe(SENDER);
      expect(pc.condition).toBe(expected);
      expect(BigInt(pc.amount)).toBe(1_500n);
    });
  });

  describe("createContractStxPostCondition", () => {
    it.each(["eq", "gt", "gte", "lt", "lte"] as const)(
      "creates contract STX post-condition for '%s'",
      (code) => {
        const pc = createContractStxPostCondition(SENDER_CONTRACT, code, 2_000n) as {
          type: string;
          address: string;
          condition: string;
          amount: string | bigint;
        };
        expect(pc.type).toBe("stx-postcondition");
        expect(pc.address).toBe(SENDER_CONTRACT);
        expect(pc.condition).toBe(code);
        expect(BigInt(pc.amount)).toBe(2_000n);
      }
    );

    it("creates contract STX post-condition even for bare principal via Pc.principal", () => {
      const pc = createContractStxPostCondition(`${SENDER}.vault`, "lte", 100n) as {
        type: string;
        address: string;
        condition: string;
      };
      expect(pc.type).toBe("stx-postcondition");
      expect(pc.address).toBe(`${SENDER}.vault`);
      expect(pc.condition).toBe("lte");
    });
  });

  describe("createFungiblePostCondition", () => {
    it.each(["eq", "gt", "gte", "lt", "lte"] as const)(
      "creates FT post-condition for '%s'",
      (code) => {
        const pc = createFungiblePostCondition(
          SENDER,
          TOKEN_CONTRACT,
          "sbtc-token",
          code,
          50_000n
        ) as {
          type: string;
          address: string;
          condition: string;
          amount: string | bigint;
          asset: string;
        };
        expect(pc.type).toBe("ft-postcondition");
        expect(pc.address).toBe(SENDER);
        expect(pc.condition).toBe(code);
        expect(BigInt(pc.amount)).toBe(50_000n);
        expect(pc.asset).toBe(`${TOKEN_CONTRACT}::sbtc-token`);
      }
    );

    it("rejects invalid token contract IDs", () => {
      expect(() =>
        createFungiblePostCondition(SENDER, "SP_NOT_A_CONTRACT", "tok", "eq", 1n)
      ).toThrow("Invalid contract ID: SP_NOT_A_CONTRACT");
    });
  });

  describe("createContractFungiblePostCondition", () => {
    it.each(["eq", "gt", "gte", "lt", "lte"] as const)(
      "creates contract FT post-condition for '%s'",
      (code) => {
        const pc = createContractFungiblePostCondition(
          SENDER_CONTRACT,
          TOKEN_CONTRACT,
          "sbtc-token",
          code,
          250n
        ) as {
          type: string;
          address: string;
          condition: string;
          amount: string | bigint;
          asset: string;
        };
        expect(pc.type).toBe("ft-postcondition");
        expect(pc.address).toBe(SENDER_CONTRACT);
        expect(pc.condition).toBe(code);
        expect(BigInt(pc.amount)).toBe(250n);
        expect(pc.asset).toBe(`${TOKEN_CONTRACT}::sbtc-token`);
      }
    );

    it("rejects invalid tokenContract without a dot separator", () => {
      expect(() =>
        createContractFungiblePostCondition(SENDER_CONTRACT, SENDER, "tok", "lte", 1n)
      ).toThrow(`Invalid contract ID: ${SENDER}`);
    });
  });

  describe("NFT post-conditions", () => {
    it("creates will-send and will-not-send NFT post-conditions for bigint, number, and ClarityValue token IDs", () => {
      const sendBigInt = createNftSendPostCondition(SENDER, NFT_CONTRACT, "monkeys", 42n) as {
        type: string;
        address: string;
        condition: string;
        asset: string;
        assetId: unknown;
      };
      expect(sendBigInt.type).toBe("nft-postcondition");
      expect(sendBigInt.address).toBe(SENDER);
      expect(sendBigInt.condition).toBe("sent");
      expect(sendBigInt.asset).toBe(`${NFT_CONTRACT}::monkeys`);

      const sendNumber = createNftSendPostCondition(SENDER, NFT_CONTRACT, "monkeys", 42) as {
        assetId: unknown;
      };
      expect(sendNumber.assetId).toEqual(sendBigInt.assetId);

      const sendCv = createNftSendPostCondition(SENDER, NFT_CONTRACT, "monkeys", uintCV(42)) as {
        assetId: unknown;
      };
      expect(sendCv.assetId).toEqual(sendBigInt.assetId);

      const notSend = createNftNotSendPostCondition(SENDER, NFT_CONTRACT, "monkeys", 7n) as {
        type: string;
        condition: string;
        asset: string;
      };
      expect(notSend.type).toBe("nft-postcondition");
      expect(notSend.condition).toBe("not-sent");
      expect(notSend.asset).toBe(`${NFT_CONTRACT}::monkeys`);
    });

    it("rejects invalid NFT contract IDs", () => {
      expect(() => createNftSendPostCondition(SENDER, "bad", "nft", 1n)).toThrow(
        "Invalid contract ID: bad"
      );
      expect(() => createNftNotSendPostCondition(SENDER, "bad", "nft", 1n)).toThrow(
        "Invalid contract ID: bad"
      );
    });
  });
});
