import { describe, it, expect } from "vitest";
import { spendableRuneUtxos } from "../../src/tools/runes.tools.js";
import type { UnisatRuneUtxo } from "../../src/services/unisat-indexer.js";

function runeUtxo(
  vout: number,
  runes: { runeid: string; amount: string }[],
  flags: { isSpent?: boolean; isOpInRBF?: boolean } = {}
): UnisatRuneUtxo {
  return {
    txid: "22".repeat(32),
    vout,
    satoshi: 546,
    scriptType: "5120",
    scriptPk: "",
    codeType: 9,
    address: "bc1p",
    height: 840_100,
    idx: 0,
    isOpInRBF: flags.isOpInRBF ?? false,
    isSpent: flags.isSpent ?? false,
    runes: runes.map((r) => ({
      ...r,
      rune: "",
      spacedRune: "",
      symbol: "",
      divisibility: 0,
    })),
  };
}

describe("spendableRuneUtxos", () => {
  it("drops spent and RBF-pending UTXOs from the inputs and the balance", () => {
    const { utxos, balance } = spendableRuneUtxos(
      [
        runeUtxo(0, [{ runeid: "840000:1", amount: "10" }]),
        runeUtxo(1, [{ runeid: "840000:1", amount: "100" }], { isSpent: true }),
        runeUtxo(2, [{ runeid: "840000:1", amount: "1000" }], { isOpInRBF: true }),
      ],
      "840000:1",
      new Set()
    );

    expect(utxos.map((u) => u.vout)).toEqual([0]);
    expect(balance).toBe(10n);
  });

  it("leaves out a rune UTXO that also holds an inscription", () => {
    const utxos = [
      runeUtxo(0, [{ runeid: "840000:1", amount: "10" }]),
      runeUtxo(1, [{ runeid: "840000:1", amount: "100" }]),
    ];
    const inscribedAt = `${utxos[1].txid}:1`;
    const result = spendableRuneUtxos(utxos, "840000:1", new Set([inscribedAt]));

    expect(result.utxos.map((u) => u.vout)).toEqual([0]);
    expect(result.balance).toBe(10n);
    expect(result.inscribed).toEqual([inscribedAt]);
  });

  it("matches rune ids by block and tx index and skips ids that do not parse", () => {
    const { balance } = spendableRuneUtxos(
      [
        runeUtxo(0, [
          { runeid: "840000:01", amount: "7" },
          { runeid: "840000:2", amount: "50" },
          { runeid: "not-an-id", amount: "99" },
        ]),
      ],
      "840000:1",
      new Set()
    );

    expect(balance).toBe(7n);
  });
});
