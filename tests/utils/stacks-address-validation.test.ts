import { describe, expect, it } from "vitest";
import { cvToString } from "@stacks/transactions";
import { isStacksAddress, isStacksPrincipal, stacksAddressSchema } from "../../src/utils/stacks-address.js";
import { parseArgToClarityValue } from "../../src/transactions/clarity-values.js";
import { inscriptionIdFromLink } from "../../src/services/legion.service.js";

const GOOD = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";

describe("Stacks address validation", () => {
  it("rejects an address with a wrong checksum", () => {
    expect(isStacksAddress(GOOD)).toBe(true);
    expect(isStacksAddress(GOOD.slice(0, -1) + "2")).toBe(false);
    expect(stacksAddressSchema.safeParse(GOOD.slice(0, -1) + "2").success).toBe(false);
  });

  it("accepts multisig addresses", () => {
    expect(stacksAddressSchema.safeParse("SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4").success).toBe(true);
  });

  it("accepts contract names with underscores and over 40 characters", () => {
    expect(isStacksPrincipal(`${GOOD}.my_contract`)).toBe(true);
    expect(isStacksPrincipal(`${GOOD}.${"a".repeat(60)}`)).toBe(true);
    expect(isStacksPrincipal(`${GOOD}.bad/name`)).toBe(false);
  });

  it("passes a contract principal with an underscore as a principal argument", () => {
    expect(cvToString(parseArgToClarityValue(`${GOOD}.my_contract`))).toBe(`${GOOD}.my_contract`);
  });
});

describe("inscriptionIdFromLink", () => {
  const id = "a".repeat(64) + "i0";
  it("reads the id from a path segment", () => {
    expect(inscriptionIdFromLink(`https://ordinals.com/content/${id}`)).toBe(id);
    expect(inscriptionIdFromLink(id.toUpperCase())).toBe(id);
  });

  it("does not take an id embedded in a longer segment", () => {
    expect(inscriptionIdFromLink(`https://x.example/f${id}x`)).toBeNull();
  });
});
