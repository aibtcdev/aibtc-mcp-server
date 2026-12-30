import { describe, expect, it } from "vitest";
import { memoForReplacement, ownTransferFromRaw } from "../../src/tools/nonce.tools.js";

const pad = (hex: string) => "0x" + hex.padEnd(68, "0");

describe("memoForReplacement", () => {
  it("drops only the trailing zero padding", () => {
    expect(memoForReplacement(pad(Buffer.from("hi").toString("hex")))).toBe("hi");
    expect(memoForReplacement(pad("610062"))).toBe("a\0b");
  });

  it("refuses a memo that is not UTF-8 instead of changing it", () => {
    expect(() => memoForReplacement(pad("ff"))).toThrow(/not UTF-8/);
  });
});

// A real mainnet STX transfer (1 uSTX, nonce 832) from SP20GPDS…JE1.
const RAW = "00000000010400040859b92e3cb137601ce04e010e81a2d0867eb4000000000000034000000000000000e100011b6a4e1d3c11356063e1603b70029fb8bcc9200cb4c0a97d5092553b5656afcc361e1dfc7d4bb5475ae438498f625579f3c30787888249195a862153eb1865090302000000000005160be1f06f3a2b37c491f3eadbd24c2209bff26d88000000000000000100000000000000000000000000000000000000000000000000000000000000000000";
const TXID = "0xdfed800ccad9e5cf36c8955121f041b2603aa73e3f4aa200e80fe99e3db74ee1";
const OWN = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";

describe("ownTransferFromRaw", () => {
  it("reads the transfer from the wallet's own signed bytes", () => {
    const t = ownTransferFromRaw(RAW, TXID, OWN, 832);
    expect(t).toMatchObject({ recipient: "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9", amount: 1n });
    expect(memoForReplacement(t.memoHex)).toBe("");
  });

  it("refuses another signer, another nonce, or bytes that do not hash to the txid", () => {
    expect(() => ownTransferFromRaw(RAW, TXID, "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9", 832)).toThrow(/not signed by/);
    expect(() => ownTransferFromRaw(RAW, TXID, OWN, 833)).toThrow(/nonce 832/);
    expect(() => ownTransferFromRaw(RAW, "0x" + "ab".repeat(32), OWN, 832)).toThrow(/hashes to/);
  });
});
