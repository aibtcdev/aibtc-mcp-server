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
  checkSwapPostConditions,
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

describe("checkSwapPostConditions", () => {
  // Live /swap answer for 1 STX -> sBTC at 1% slippage (quote: 394 sats).
  const STX = "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.token-stx-v-1-2";
  const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
  const live = () => [
    { amount: "1000000", sender_address: "tx-sender", condition_code: "less_than_or_equal_to", token_contract: STX, token_asset_name: STX, post_condition_type: "standard_stx" },
    { amount: "390", sender_address: "tx-sender", condition_code: "greater_than_or_equal_to", token_contract: SBTC, token_asset_name: "sbtc-token", post_condition_type: "standard_fungible" },
  ];
  const request = {
    caller: CALLER,
    inputToken: STX,
    outputToken: SBTC,
    amountInBase: "1000000",
    quotedOutBase: "394",
    slippagePct: 1,
  };

  it("accepts the live answer", () => {
    expect(() => checkSwapPostConditions(live(), request)).not.toThrow();
  });

  it("refuses a larger input, an uncapped input, another token, or a lowered minimum", () => {
    const larger = live(); larger[0].amount = "2000000";
    expect(() => checkSwapPostConditions(larger, request)).toThrow(/more than the requested/);
    const uncapped = live(); uncapped[0].condition_code = "greater_than_or_equal_to";
    expect(() => checkSwapPostConditions(uncapped, request)).toThrow(/not capped/);
    const other = live(); other.push({ ...other[0], token_contract: "SP000000000000000000002Q6VF78.other", amount: "5" });
    expect(() => checkSwapPostConditions(other, request)).toThrow(/other than the swap input/);
    const lowMin = live(); lowMin[1].amount = "1";
    expect(() => checkSwapPostConditions(lowMin, request)).toThrow(/below the quote/);
    expect(() => checkSwapPostConditions([live()[0]], request)).toThrow(/0 output minimums/);
  });

  it("validates literal caller addresses just like tx-sender", () => {
    const literalOther = live();
    literalOther.push({ ...literalOther[0], sender_address: CALLER, token_contract: "SP000000000000000000002Q6VF78.other", amount: "5" });
    expect(() => checkSwapPostConditions(literalOther, request)).toThrow(/other than the swap input/);

    const literalUncapped = live();
    literalUncapped[0].sender_address = CALLER;
    literalUncapped[0].condition_code = "greater_than_or_equal_to";
    expect(() => checkSwapPostConditions(literalUncapped, request)).toThrow(/not capped/);

    const literalLarger = live();
    literalLarger[0].sender_address = CALLER;
    literalLarger[0].amount = "2000000";
    expect(() => checkSwapPostConditions(literalLarger, request)).toThrow(/more than the requested/);

    const literalOutput = live();
    literalOutput[1].sender_address = CALLER;
    expect(() => checkSwapPostConditions(literalOutput, request)).toThrow(/other than the swap input/);
  });

  it("rejects mismatched post_condition_type for STX and fungible tokens", () => {
    const stxAsFt = live();
    stxAsFt[0].post_condition_type = "standard_fungible";
    expect(() => checkSwapPostConditions(stxAsFt, request)).toThrow(/expected an STX post condition type/);

    const ftOutputAsStx = live();
    ftOutputAsStx[1].post_condition_type = "standard_stx";
    expect(() => checkSwapPostConditions(ftOutputAsStx, request)).toThrow(/expected a fungible post condition type/);

    const ftInputAsStx = [
      { amount: "1000", sender_address: "tx-sender", condition_code: "less_than_or_equal_to", token_contract: SBTC, token_asset_name: "sbtc-token", post_condition_type: "standard_stx" },
      { amount: "390", sender_address: "tx-sender", condition_code: "greater_than_or_equal_to", token_contract: STX, token_asset_name: STX, post_condition_type: "standard_stx" },
    ];
    expect(() =>
      checkSwapPostConditions(ftInputAsStx, { ...request, inputToken: SBTC, outputToken: STX, amountInBase: "1000" })
    ).toThrow(/expected a fungible post condition type/);
  });

  it("accepts every recorded DLMM/XYK route, where the minimum may sit on the pool", () => {
    for (const r of fixture.routes) {
      const minimum = r.swap.post_conditions.find((pc: { condition_code: string }) => pc.condition_code === "greater_than_or_equal_to");
      expect(() =>
        checkSwapPostConditions(r.swap.post_conditions, {
          caller: CALLER,
          inputToken: fixture.request.inputToken,
          outputToken: fixture.request.outputToken,
          amountInBase: fixture.request.amountInBase,
          // the recorded minimum is the quote less slippage; use it as the quote
          quotedOutBase: minimum.amount,
          slippagePct: fixture.request.slippagePct,
        })
      ).not.toThrow();
    }
  });
});
