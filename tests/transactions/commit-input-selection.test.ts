import { describe, it, expect } from "vitest";
import { selectCommitInputs } from "../../src/transactions/inscription-builder.js";
import { DUST_THRESHOLD } from "../../src/config/bitcoin-constants.js";

const utxo = (value: number, i = 0) => ({
  txid: i.toString(16).padStart(64, "0"),
  vout: 0,
  value,
  status: { confirmed: true },
});

describe("selectCommitInputs", () => {
  it("sizes the fee on the inputs it picks, not on every UTXO offered", () => {
    const utxos = [utxo(20_000), ...Array.from({ length: 100 }, (_, i) => utxo(600, i + 1))];
    const r = selectCommitInputs(utxos as never, 4_000, 20);
    expect(r.selectedUtxos).toHaveLength(1);
    expect(r.changeAmount).toBeGreaterThanOrEqual(DUST_THRESHOLD);
    expect(20_000 - 4_000 - r.fee).toBe(r.changeAmount);
  });

  it("puts change below dust into the fee instead of failing", () => {
    const r = selectCommitInputs([utxo(2_900)] as never, 2_221, 5);
    expect(r.changeAmount).toBe(0);
    expect(r.fee).toBe(2_900 - 2_221);
  });

  it("fails with the amounts when the inputs cannot pay", () => {
    expect(() => selectCommitInputs([utxo(2_500)] as never, 2_221, 5)).toThrow(
      /Insufficient funds: have 2500 sats, need \d+ sats/
    );
  });
});
