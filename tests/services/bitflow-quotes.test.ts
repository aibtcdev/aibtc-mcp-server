/**
 * Pure Bitflow quote-engine v2 helpers, run against real `/quotes/v2/swap`
 * responses and the live contract ABIs (captured in
 * tests/fixtures/bitflow-swap-sbtc-stx.json: 1,000 sats sBTC → STX).
 */
import { describe, it, expect } from "vitest";
import { cvToString } from "@stacks/transactions";
import {
  buildSwapArgs,
  buildSwapPostConditions,
  fromBaseUnits,
  isDigits,
  toBaseUnits,
  type AbiFunction,
  type BitflowV2SwapParams,
} from "../../src/services/bitflow-quotes.js";
import fixture from "../fixtures/bitflow-swap-sbtc-stx.json" with { type: "json" };

const CALLER = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const STX = "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.token-stx-v-1-2";

type Route = { pools: string[]; lastPool: string; swap: BitflowV2SwapParams; abi: AbiFunction };
const routes = fixture.routes as unknown as Route[];
const dlmm = routes.find((r) => r.lastPool.includes("dlmm"))!;
const xyk = routes.find((r) => r.lastPool.includes("xyk"))!;

describe("isDigits", () => {
  it("accepts ASCII digits only", () => {
    expect(isDigits("0")).toBe(true);
    expect(isDigits("1234567890")).toBe(true);
    for (const s of ["", "1.5", "-1", "1e3", " 1", "１"]) expect(isDigits(s)).toBe(false);
  });
});

describe("toBaseUnits / fromBaseUnits", () => {
  it("converts decimal amounts exactly", () => {
    expect(toBaseUnits("1", 6, "STX")).toBe("1000000");
    expect(toBaseUnits("0.00001", 8, "sBTC")).toBe("1000");
    expect(toBaseUnits("12.5", 6, "STX")).toBe("12500000");
  });

  it("refuses more decimals than the token has, and non-numbers", () => {
    expect(() => toBaseUnits("0.0000001", 6, "STX")).toThrow();
    expect(() => toBaseUnits("abc", 6, "STX")).toThrow();
    expect(() => toBaseUnits("1.2.3", 6, "STX")).toThrow();
  });

  it("formats base units without trailing zeros", () => {
    expect(fromBaseUnits("1000", 8)).toBe("0.00001");
    expect(fromBaseUnits("2443307", 6)).toBe("2.443307");
    expect(fromBaseUnits("1000000", 6)).toBe("1");
  });
});

describe("buildSwapPostConditions (real /swap responses)", () => {
  it("fixture has a DLMM and an XYK route", () => {
    expect(dlmm).toBeDefined();
    expect(xyk).toBeDefined();
  });

  it("XYK: moves the tx-sender >= STX output condition to the paying pool", () => {
    const raw = xyk.swap.post_conditions;
    expect(raw.some((pc) => pc.sender_address === "tx-sender" && pc.token_contract === STX)).toBe(true);
    const pcs = buildSwapPostConditions(raw, CALLER, { token: STX, pool: xyk.lastPool });
    const input = pcs.find((pc) => pc.type === "ft-postcondition")!;
    const output = pcs.find((pc) => pc.type === "stx-postcondition")!;
    expect(input).toMatchObject({ address: CALLER, condition: "lte", amount: "1000" });
    expect(output).toMatchObject({ address: xyk.lastPool, condition: "gte" });
  });

  it("DLMM: keeps the pool Bitflow names as the STX sender", () => {
    const pcs = buildSwapPostConditions(dlmm.swap.post_conditions, CALLER, {
      token: STX,
      pool: dlmm.lastPool,
    });
    const output = pcs.find((pc) => pc.type === "stx-postcondition")!;
    expect(output).toMatchObject({ address: dlmm.lastPool, condition: "gte" });
    expect(pcs.find((pc) => pc.type === "ft-postcondition")).toMatchObject({ address: CALLER });
  });

  it("never leaves a tx-sender >= condition on the caller's STX", () => {
    for (const r of routes) {
      const pcs = buildSwapPostConditions(r.swap.post_conditions, CALLER, { token: STX, pool: r.lastPool });
      expect(
        pcs.some((pc) => pc.type === "stx-postcondition" && pc.address === CALLER && pc.condition === "gte")
      ).toBe(false);
    }
  });

  it("rejects an unknown condition code or type instead of guessing", () => {
    const pc = xyk.swap.post_conditions[0];
    expect(() =>
      buildSwapPostConditions([{ ...pc, condition_code: "not_equal" }], CALLER, { token: STX, pool: xyk.lastPool })
    ).toThrow(/unknown condition_code/);
    expect(() =>
      buildSwapPostConditions([{ ...pc, post_condition_type: "standard_nft" }], CALLER, { token: STX, pool: xyk.lastPool })
    ).toThrow(/unknown post_condition_type/);
  });
});

describe("buildSwapArgs (live ABIs)", () => {
  it("XYK swap-helper-a: one arg per ABI argument, typed as the ABI says", () => {
    const args = buildSwapArgs(xyk.swap, xyk.abi);
    expect(args).toHaveLength(xyk.abi.args.length);
    const byName = Object.fromEntries(xyk.abi.args.map((a, i) => [a.name, cvToString(args[i])]));
    expect(byName.amount).toBe("u1000");
    expect(byName["min-received"]).toMatch(/^u\d+$/);
    expect(byName["xyk-pools"]).toContain(xyk.lastPool);
  });

  it("DLMM swap-simple-multi: builds the swaps list", () => {
    const args = buildSwapArgs(dlmm.swap, dlmm.abi);
    expect(args).toHaveLength(dlmm.abi.args.length);
    expect(cvToString(args[0])).toContain(dlmm.lastPool);
  });

  it("refuses parameters that do not match the ABI", () => {
    expect(() => buildSwapArgs({ ...xyk.swap, swap_parameters_typed: [] }, xyk.abi)).toThrow();
  });
});
