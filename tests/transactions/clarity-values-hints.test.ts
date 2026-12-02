import { describe, it, expect } from "vitest";
import { ClarityType, cvToString } from "@stacks/transactions";
import { parseArgToClarityValue } from "../../src/transactions/clarity-values.js";
import { jsonToClarityValue } from "../../src/tools/signing.tools.js";

describe("parseArgToClarityValue type hints", () => {
  it("treats {type:'none'} without a value as none, not a tuple", () => {
    expect(parseArgToClarityValue({ type: "none" }).type).toBe(ClarityType.OptionalNone);
  });

  it("accepts 'buff' as an alias for 'buffer'", () => {
    expect(cvToString(parseArgToClarityValue({ type: "buff", value: "0x12" }))).toBe("0x12");
  });

  it("accepts integer numbers and decimal strings for uint/int", () => {
    expect(cvToString(parseArgToClarityValue({ type: "uint", value: 5 }))).toBe("u5");
    expect(cvToString(parseArgToClarityValue({ type: "uint", value: "18446744073709551616" }))).toBe(
      "u18446744073709551616"
    );
    expect(cvToString(parseArgToClarityValue({ type: "int", value: "-7" }))).toBe("-7");
  });

  it.each([true, false, "", " ", "1.5", 1.5, "0x10", "1e3", null])(
    "rejects a non-integer uint/int value (%j)",
    (value) => {
      expect(() => parseArgToClarityValue({ type: "uint", value })).toThrow(
        "uint type requires an integer number or decimal string"
      );
      expect(() => parseArgToClarityValue({ type: "int", value })).toThrow(
        "int type requires an integer number or decimal string"
      );
    }
  );
});

describe("jsonToClarityValue integer handling", () => {
  it.each([true, "", "1.5", 1.5])("rejects a non-integer uint/int hint (%j)", (value) => {
    expect(() => jsonToClarityValue({ type: "uint", value })).toThrow("uint type requires");
    expect(() => jsonToClarityValue({ type: "int", value })).toThrow("int type requires");
  });

  it("rejects fractional implicit numbers instead of flooring", () => {
    expect(() => jsonToClarityValue({ amount: 2.5 })).toThrow("non-integer");
    expect(() => jsonToClarityValue(-0.5)).toThrow("non-integer");
  });

  it("keeps integer implicit numbers", () => {
    expect(cvToString(jsonToClarityValue(-3))).toBe("-3");
  });
});
