import { describe, it, expect, vi, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import * as btc from "@scure/btc-signer";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import {
  deriveChildRevealScript,
  buildChildRevealTransaction,
} from "../../src/transactions/child-inscription-builder.js";
import { InscriptionParser } from "../../src/services/inscription-parser.js";

function childRevealVins() {
  const btcPriv = randomBytes(32);
  const trPriv = randomBytes(32);
  const trPub = schnorr.getPublicKey(trPriv);
  const revealScript = deriveChildRevealScript({
    inscription: { contentType: "text/markdown", body: Buffer.from("# soul") },
    parentInscriptionId: `${randomBytes(32).toString("hex")}i0`,
    senderPubKey: secp256k1.getPublicKey(btcPriv, true),
    network: "mainnet",
  } as never);
  const { tx } = buildChildRevealTransaction({
    commitTxid: randomBytes(32).toString("hex"),
    commitVout: 0,
    commitAmount: 10_000,
    revealScript,
    parentUtxo: { txid: randomBytes(32).toString("hex"), vout: 0, value: 546 },
    parentOwnerTaprootInternalPubKey: trPub,
    recipientAddress: btc.p2tr(trPub).address!,
    feeRate: 2,
    network: "mainnet",
  } as never);
  tx.sign(btcPriv);
  tx.sign(trPriv);
  tx.finalize();
  return Array.from({ length: tx.inputsLength }, (_, i) => ({
    witness: (tx.getInput(i).finalScriptWitness ?? []).map((w) => Buffer.from(w).toString("hex")),
  }));
}

describe("getInscriptionsFromTx reads every input", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("finds a child inscription in input 1 behind the key-path parent input", async () => {
    const vin = childRevealVins();
    expect(vin.map((v) => v.witness.length)).toEqual([1, 3]);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ txid: "x", vin }), { status: 200 }));
    const found = await new InscriptionParser("mainnet").getInscriptionsFromTx("x");
    expect(found?.map((i) => i.contentType)).toEqual(["text/markdown"]);
  });

  it("returns undefined for a transaction with no script-path inputs", async () => {
    const vin = [{ witness: ["30".repeat(71), "02" + "11".repeat(32)] }]; // P2WPKH: sig, pubkey
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ txid: "x", vin }), { status: 200 }));
    expect(await new InscriptionParser("mainnet").getInscriptionsFromTx("x")).toBeUndefined();
  });
});
