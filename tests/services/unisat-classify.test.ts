import { describe, expect, it, vi } from "vitest";
import { UnisatIndexer, inscriptionOutpoint } from "../../src/services/unisat-indexer.js";

const T = (n: string) => n.repeat(64);
const utxo = (txid: string, vout: number, value = 1000) =>
  ({ txid, vout, value, status: { confirmed: true } }) as never;

describe("inscriptionOutpoint", () => {
  it("joins the inscription's UTXO as txid:vout", () => {
    expect(inscriptionOutpoint({ inscriptionId: "x", utxo: { txid: T("a"), vout: 1, satoshi: 546 } } as never)).toBe(
      `${T("a")}:1`
    );
  });

  it("throws when Unisat sends no UTXO, so it is never counted as safe to spend", () => {
    expect(() => inscriptionOutpoint({ inscriptionId: "x" } as never)).toThrow(/cannot tell which outputs/);
  });
});

describe("classifyUtxosFromList", () => {
  it("splits UTXOs into inscription, rune and cardinal by outpoint", async () => {
    const indexer = new UnisatIndexer("mainnet");
    vi.spyOn(indexer, "getInscriptionsForAddress").mockResolvedValue([
      { inscriptionId: "i", utxo: { txid: T("a"), vout: 0, satoshi: 546 } } as never,
    ]);
    vi.spyOn(indexer as never, "getAllRuneUtxos").mockResolvedValue([{ txid: T("b"), vout: 1 }] as never);
    const out = await indexer.classifyUtxosFromList("bc1q", [
      utxo(T("a"), 0),
      utxo(T("a"), 1), // same tx, other output: cardinal
      utxo(T("b"), 1),
      utxo(T("c"), 0),
    ]);
    expect(out.inscription.map((u) => `${u.txid.slice(0, 1)}:${u.vout}`)).toEqual(["a:0"]);
    expect(out.rune.map((u) => `${u.txid.slice(0, 1)}:${u.vout}`)).toEqual(["b:1"]);
    expect(out.cardinal.map((u) => `${u.txid.slice(0, 1)}:${u.vout}`)).toEqual(["a:1", "c:0"]);
  });
});
