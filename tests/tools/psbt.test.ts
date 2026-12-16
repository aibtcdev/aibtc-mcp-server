import { beforeEach, describe, expect, it, vi } from "vitest";
import * as btc from "@scure/btc-signer";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";

const BUYER_PRIVATE_KEY = hex.decode("11".repeat(32));
const BUYER_PUBLIC_KEY = secp256k1.getPublicKey(BUYER_PRIVATE_KEY, true);
const BUYER_P2WPKH = btc.p2wpkh(BUYER_PUBLIC_KEY, btc.NETWORK);
const BUYER_ADDRESS = BUYER_P2WPKH.address!;

const SELLER_PRIVATE_KEY = hex.decode("22".repeat(32));
const SELLER_P2WPKH = btc.p2wpkh(secp256k1.getPublicKey(SELLER_PRIVATE_KEY, true), btc.NETWORK);
const SELLER_ADDRESS = SELLER_P2WPKH.address!;

const mockGetActiveAccount = vi.fn();
const mockReserve = vi.fn();
const mockGetTxHex = vi.fn();
const mockGetFeeTiers = vi.fn();
const mockGetUtxos = vi.fn();
const mockBroadcastTransaction = vi.fn();

vi.mock("../../src/config/networks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/networks.js")>();
  return { ...actual, NETWORK: "mainnet" };
});

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getActiveAccount: mockGetActiveAccount,
  }),
}));

vi.mock("../../src/services/spend-limiter.js", () => ({
  getSpendLimiter: () => ({
    reserve: mockReserve,
    release: vi.fn(),
  }),
}));

// Funding UTXOs come from the cardinal (inscription-free) set.
vi.mock("../../src/services/unisat-indexer.js", () => ({
  UnisatIndexer: class {
    getCardinalUtxos = mockGetUtxos;
  },
}));

vi.mock("../../src/services/mempool-api.js", () => ({
  MempoolApi: class {
    getTxHex = mockGetTxHex;
    getFeeTiers = mockGetFeeTiers;
    getUtxos = mockGetUtxos;
    broadcastTransaction = mockBroadcastTransaction;
  },
  getMempoolTxUrl: (txid: string) => `https://mempool.space/tx/${txid}`,
}));

const { registerPsbtTools } = await import("../../src/tools/psbt.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function setupPsbtTools() {
  const tools = new Map<string, Handler>();
  registerPsbtTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      tools.set(name, handler);
    },
  } as never);
  return tools;
}

function buildUnsignedBuyerPsbt(inputAmount = 20_000n, outputAmount = 19_000n): string {
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  tx.addInput({
    txid: "aa".repeat(32),
    index: 0,
    witnessUtxo: { amount: inputAmount, script: BUYER_P2WPKH.script },
  });
  tx.addOutputAddress(SELLER_ADDRESS, outputAmount, btc.NETWORK);
  return Buffer.from(tx.toPSBT()).toString("base64");
}

function buildSellerSourceTxHex(amount = 546n): { txid: string; hex: string } {
  const tx = new btc.Transaction({ allowUnknownOutputs: true, disableScriptCheck: true });
  tx.addInput({
    txid: "bb".repeat(32),
    index: 0,
    witnessUtxo: { amount: 10_000n, script: SELLER_P2WPKH.script },
  });
  tx.addOutputAddress(SELLER_ADDRESS, amount, btc.NETWORK);
  tx.sign(SELLER_PRIVATE_KEY);
  tx.finalize();
  return { txid: tx.id, hex: Buffer.from(tx.extract()).toString("hex") };
}

describe("PSBT tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveAccount.mockReturnValue({
      address: "SP000000000000000000002Q6VF78",
      btcAddress: BUYER_ADDRESS,
      btcPublicKey: BUYER_PUBLIC_KEY,
      btcPrivateKey: BUYER_PRIVATE_KEY,
    });
    mockReserve.mockResolvedValue({ id: "res-1" });
    mockGetFeeTiers.mockResolvedValue({ fast: 10, medium: 5, slow: 2 });
    mockBroadcastTransaction.mockResolvedValue("ff".repeat(32));
  });

  it("decodes unsigned and finalized PSBTs via psbt_decode and rejects empty payloads", async () => {
    const tools = setupPsbtTools();
    const unsignedPsbt = buildUnsignedBuyerPsbt();

    const unsignedRes = await tools.get("psbt_decode")!({ psbtBase64: unsignedPsbt });
    expect(unsignedRes.isError, unsignedRes.content[0].text).toBeFalsy();
    expect(JSON.parse(unsignedRes.content[0].text)).toMatchObject({ isFinal: false, vsize: null });

    const signed = await tools.get("psbt_sign")!({
      psbtBase64: unsignedPsbt,
      finalizeSignedInputs: true,
    });
    const finalizedPsbt = JSON.parse(signed.content[0].text).psbtBase64;

    const decoded = await tools.get("psbt_decode")!({ psbtBase64: finalizedPsbt });
    expect(decoded.isError, decoded.content[0].text).toBeFalsy();
    const body = JSON.parse(decoded.content[0].text);
    expect(body).toMatchObject({
      isFinal: true,
      inputsLength: 1,
      outputsLength: 1,
      inputs: [{ index: 0, scriptType: "wpkh", amountSats: "20000", hasWitnessUtxo: true, status: "finalized" }],
      outputs: [{ index: 0, amountSats: "19000", address: SELLER_ADDRESS }],
    });

    const bad = await tools.get("psbt_decode")!({ psbtBase64: "" });
    expect(bad.isError).toBe(true);
  });

  it("signs and finalizes matching inputs in psbt_sign while metering outflow", async () => {
    const tools = setupPsbtTools();
    const psbtBase64 = buildUnsignedBuyerPsbt(20_000n, 19_000n);

    const signed = await tools.get("psbt_sign")!({
      psbtBase64,
      finalizeSignedInputs: true,
    });
    expect(signed.isError).toBeFalsy();
    const body = JSON.parse(signed.content[0].text);
    expect(body).toMatchObject({
      success: true,
      signedInputs: [0],
      finalizedInputs: [0],
      skippedInputs: [],
    });
    expect(mockReserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: 20_000n }],
      "SP000000000000000000002Q6VF78"
    );

    // Signed (unfinalized) PSBT can be finalized and broadcast via psbt_broadcast
    const signedForBroadcast = await tools.get("psbt_sign")!({
      psbtBase64,
      finalizeSignedInputs: false,
    });
    const signedBody = JSON.parse(signedForBroadcast.content[0].text);
    const broadcast = await tools.get("psbt_broadcast")!({ psbtBase64: signedBody.psbtBase64 });
    expect(broadcast.isError, broadcast.content[0].text).toBeFalsy();
    const broadcastBody = JSON.parse(broadcast.content[0].text);
    expect(broadcastBody.txid).toBe("ff".repeat(32));
    expect(mockBroadcastTransaction).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f]+$/));
  });

  it("signs this wallet's own key-path Taproot input that lacks tapInternalKey", async () => {
    const trPriv = hex.decode("33".repeat(32));
    const trPub = schnorr.getPublicKey(trPriv);
    const trOut = btc.p2tr(trPub, undefined, btc.NETWORK);
    const other = btc.p2tr(schnorr.getPublicKey(hex.decode("44".repeat(32))), undefined, btc.NETWORK);
    mockGetActiveAccount.mockReturnValue({
      address: "SP000000000000000000002Q6VF78",
      btcAddress: BUYER_ADDRESS,
      btcPublicKey: BUYER_PUBLIC_KEY,
      btcPrivateKey: BUYER_PRIVATE_KEY,
      taprootAddress: trOut.address,
      taprootPublicKey: trPub,
      taprootPrivateKey: trPriv,
    });
    // As psbt_create_ordinal_buy builds a seller input: witnessUtxo only.
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({ txid: "cc".repeat(32), index: 0, witnessUtxo: { amount: 546n, script: trOut.script } });
    tx.addInput({ txid: "dd".repeat(32), index: 0, witnessUtxo: { amount: 546n, script: other.script } });
    tx.addOutputAddress(BUYER_ADDRESS, 546n, btc.NETWORK);
    const psbtBase64 = Buffer.from(tx.toPSBT()).toString("base64");

    const res = await setupPsbtTools().get("psbt_sign")!({ psbtBase64, signInputs: [0, 1] });
    const body = JSON.parse(res.content[0].text);
    expect(body.signedInputs).toEqual([0]);
    // Someone else's Taproot output is never given this wallet's key.
    expect(body.skippedInputs.map((x: { index: number }) => x.index)).toEqual([1]);
  });

  it("reports a script-path multisig input with one signature as partially signed", async () => {
    const privs = ["55", "66", "77"].map((b) => hex.decode(b.repeat(32)));
    const ms = btc.p2tr_ms(2, privs.map((k) => schnorr.getPublicKey(k)));
    const out = btc.p2tr(undefined, ms, btc.NETWORK, true);
    const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
    tx.addInput({ txid: "ee".repeat(32), index: 0, witnessUtxo: { amount: 10_000n, script: out.script }, ...out });
    tx.addOutputAddress(BUYER_ADDRESS, 9_000n, btc.NETWORK);
    tx.signIdx(privs[0], 0);
    expect(tx.getInput(0).tapScriptSig?.length).toBe(1);

    const res = await setupPsbtTools().get("psbt_decode")!({
      psbtBase64: Buffer.from(tx.toPSBT()).toString("base64"),
    });
    expect(res.content[0].text).toContain("partially_signed");
  });

  it("returns an error in psbt_sign when no input matches or wallet is locked", async () => {
    const tools = setupPsbtTools();

    const outOfRange = await tools.get("psbt_sign")!({
      psbtBase64: buildUnsignedBuyerPsbt(),
      signInputs: [9],
    });
    expect(outOfRange.isError).toBe(true);
    expect(JSON.parse(outOfRange.content[0].text)).toMatchObject({
      success: false,
      signedInputs: [],
      skippedInputs: [{ index: 9, reason: "input index out of range" }],
    });

    mockGetActiveAccount.mockReturnValue(null);
    const locked = await tools.get("psbt_sign")!({ psbtBase64: buildUnsignedBuyerPsbt() });
    expect(locked.isError).toBe(true);
    expect(locked.content[0].text).toMatch(/wallet_unlock/);
  });

  it("builds a buyer inscription PSBT with change via psbt_create_ordinal_buy", async () => {
    const tools = setupPsbtTools();
    const source = buildSellerSourceTxHex(546n);
    mockGetTxHex.mockResolvedValue(source.hex);
    mockGetUtxos.mockResolvedValue([
      { txid: "cc".repeat(32), vout: 0, value: 50_000, status: { confirmed: true } },
    ]);

    const res = await tools.get("psbt_create_ordinal_buy")!({
      inscriptionUtxo: `${source.txid}:0`,
      sellerAddress: SELLER_ADDRESS,
      priceSats: 10_000,
      buyerReceiveAddress: BUYER_ADDRESS,
      feeRate: "medium",
    });

    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0].text);
    expect(body.summary).toMatchObject({
      inscriptionUtxo: `${source.txid}:0`,
      inscriptionValueSats: 546,
      sellerAddress: SELLER_ADDRESS,
      buyerFundingAddress: BUYER_ADDRESS,
      buyerReceiveAddress: BUYER_ADDRESS,
      priceSats: 10_000,
      feeRate: 5,
      buyerInputCount: 1,
      includesChange: true,
      sellerInputIndex: 0,
      buyerInputIndexes: [1],
    });

    const decoded = btc.Transaction.fromPSBT(Buffer.from(body.psbtBase64, "base64"), {
      allowUnknownInputs: true,
      allowUnknownOutputs: true,
      disableScriptCheck: true,
    });
    expect(decoded.inputsLength).toBe(2);
    expect(decoded.outputsLength).toBe(3);
  });

  it("fails psbt_create_ordinal_buy when UTXOs cannot cover price plus fee", async () => {
    const tools = setupPsbtTools();
    const source = buildSellerSourceTxHex(546n);
    mockGetTxHex.mockResolvedValue(source.hex);
    mockGetUtxos.mockResolvedValue([
      { txid: "cc".repeat(32), vout: 0, value: 1_000, status: { confirmed: true } },
    ]);

    const res = await tools.get("psbt_create_ordinal_buy")!({
      inscriptionUtxo: `${source.txid}:0`,
      sellerAddress: SELLER_ADDRESS,
      priceSats: 10_000,
      buyerReceiveAddress: BUYER_ADDRESS,
      feeRate: 5,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Insufficient buyer funds/);
  });
});
