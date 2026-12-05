import { beforeEach, describe, expect, it, vi } from "vitest";
import * as btc from "@scure/btc-signer";
import { deriveBitcoinKeyPair, deriveTaprootKeyPair } from "../../src/utils/bitcoin.js";
import type { UTXO } from "../../src/services/mempool-api.js";

// The reveal tools resolve a live fee tier at reveal time. The commit only
// locked the reveal fee at its own rate plus 1,000 sats of padding, so a tier
// that rose since then must be capped at what the commit output can pay
// (as legion_inscribe_reveal does), not fail with the dust error.

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const btcKey = deriveBitcoinKeyPair(MNEMONIC, "mainnet");
const taprootKey = deriveTaprootKeyPair(MNEMONIC, "mainnet");

const fees = { fastestFee: 11, halfHourFee: 11, hourFee: 11, economyFee: 1, minimumFee: 1 };
vi.mock("../../src/services/mempool-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/mempool-api.js")>();
  return {
    ...actual,
    MempoolApi: class {
      async getFeeEstimates() {
        return { ...fees };
      }
    },
  };
});

const broadcastHexes: string[] = [];
vi.mock("../../src/services/btc-spend.js", () => ({
  meteredBtcBroadcast: vi.fn(async (_api: unknown, hex: string) => {
    broadcastHexes.push(hex);
    return "c".repeat(64);
  }),
}));

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getSessionInfo: () => ({
      btcAddress: btcKey.address,
      taprootAddress: taprootKey.address,
    }),
    getAccount: () => ({
      btcPrivateKey: btcKey.privateKey,
      btcPublicKey: btcKey.publicKeyBytes,
      taprootPrivateKey: taprootKey.privateKey,
      taprootPublicKey: taprootKey.internalPubKeyBytes,
    }),
  }),
}));

const PARENT_VALUE = 546;
vi.mock("../../src/transactions/child-inscription-builder.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/transactions/child-inscription-builder.js")>();
  return {
    ...actual,
    lookupParentInscription: vi.fn(async () => ({
      txid: "b".repeat(64),
      vout: 0,
      value: PARENT_VALUE,
      address: taprootKey.address,
      output: `${"b".repeat(64)}:0`,
    })),
  };
});

vi.mock("../../src/config/networks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/networks.js")>();
  return { ...actual, NETWORK: "mainnet" };
});

const { registerOrdinalsTools } = await import("../../src/tools/ordinals.tools.js");
const { registerChildInscriptionTools } = await import(
  "../../src/tools/child-inscription.tools.js"
);
const { buildCommitTransaction } = await import("../../src/transactions/inscription-builder.js");
const {
  buildChildCommitTransaction,
  deriveChildRevealScript,
  estimateChildRevealVsize,
  computeMaxRevealFeeRate,
} = await import("../../src/transactions/child-inscription-builder.js");
const { DUST_THRESHOLD } = await import("../../src/config/bitcoin-constants.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

const handlers = new Map<string, Handler>();
const server = {
  registerTool: (name: string, _config: unknown, handler: Handler) => {
    handlers.set(name, handler);
  },
};
registerOrdinalsTools(server as never);
registerChildInscriptionTools(server as never);

async function call(name: string, args: Record<string, unknown>) {
  const result = await handlers.get(name)!(args);
  const text = result.content[0].text;
  return { isError: result.isError === true, text, json: result.isError ? null : JSON.parse(text) };
}

const utxos: UTXO[] = [
  { txid: "0".repeat(64), vout: 0, value: 50_000_000, status: { confirmed: true, block_height: 800000 } },
];
const PARENT_ID = `${"b".repeat(64)}i0`;
const COMMIT_RATE = 10;
const body10k = new Uint8Array(10_000).fill(65);
const contentBase64 = Buffer.from(body10k).toString("base64");
const contentType = "text/plain";

function plainCommit() {
  return buildCommitTransaction({
    utxos,
    inscription: { contentType, body: body10k },
    feeRate: COMMIT_RATE,
    senderPubKey: btcKey.publicKeyBytes,
    senderAddress: btcKey.address,
    network: "mainnet",
  });
}

function childCommit() {
  return buildChildCommitTransaction({
    utxos,
    inscription: { contentType, body: body10k },
    parentInscriptionId: PARENT_ID,
    feeRate: COMMIT_RATE,
    senderPubKey: btcKey.publicKeyBytes,
    senderAddress: btcKey.address,
    network: "mainnet",
  });
}

function lastBroadcast() {
  return btc.Transaction.fromRaw(Buffer.from(broadcastHexes[broadcastHexes.length - 1], "hex"), {
    allowUnknownOutputs: true,
  });
}

describe.each([
  {
    tool: "inscribe_reveal",
    commit: plainCommit,
    extra: {},
    inputValue: (revealAmount: number) => revealAmount,
    childOutput: 0,
  },
  {
    tool: "inscribe_child_reveal",
    commit: childCommit,
    extra: { parentInscriptionId: PARENT_ID },
    inputValue: (revealAmount: number) => revealAmount + PARENT_VALUE,
    childOutput: 1,
  },
])("$tool fee rate cap (10 kB body committed at 10 sat/vB)", ({ tool, commit, extra, inputValue, childOutput }) => {
  const committed = commit();
  const args = {
    commitTxid: "a".repeat(64),
    revealAmount: committed.revealAmount,
    contentType,
    contentBase64,
    ...extra,
  };

  beforeEach(() => {
    broadcastHexes.length = 0;
    fees.fastestFee = 11;
    fees.halfHourFee = 11;
    fees.hourFee = 11;
  });

  it("the commit output cannot pay 11 sat/vB (the case the cap is for)", () => {
    const max = computeMaxRevealFeeRate(
      committed.revealAmount,
      committed.revealScript,
      tool === "inscribe_child_reveal" ? PARENT_VALUE : undefined
    );
    expect(max).toBe(COMMIT_RATE);
  });

  it("default tier at 11 sat/vB is capped at the commit's ceiling and broadcasts", async () => {
    const res = await call(tool, args);
    expect(res.isError, res.text).toBe(false);
    expect(res.json.reveal.feeRate).toBe(COMMIT_RATE);
    expect(res.json.reveal.maxRevealFeeRate).toBe(COMMIT_RATE);
    expect(res.json.feeRateNote).toContain("11 sat/vB");

    const tx = lastBroadcast();
    const outputs = Array.from({ length: tx.outputsLength }, (_, i) => Number(tx.getOutput(i).amount));
    expect(outputs.every((v) => v >= DUST_THRESHOLD)).toBe(true);
    const fee = inputValue(committed.revealAmount) - outputs.reduce((a, b) => a + b, 0);
    expect(fee).toBe(res.json.reveal.fee);
    expect(fee / tx.vsize).toBeGreaterThanOrEqual(COMMIT_RATE);
    expect(outputs[childOutput]).toBeGreaterThanOrEqual(DUST_THRESHOLD);
  });

  it.each(["fast", "medium", "slow"])("named tier %s is capped too", async (tier) => {
    const res = await call(tool, { ...args, feeRate: tier });
    expect(res.isError, res.text).toBe(false);
    expect(res.json.reveal.feeRate).toBe(COMMIT_RATE);
    expect(res.json.feeRateNote).toContain(`"${tier}"`);
  });

  it("a live tier under the ceiling is used as is", async () => {
    fees.halfHourFee = 7;
    const res = await call(tool, args);
    expect(res.isError, res.text).toBe(false);
    expect(res.json.reveal.feeRate).toBe(7);
    expect(res.json.feeRateNote).toBeUndefined();
  });

  it("an explicit rate at the ceiling is accepted", async () => {
    const res = await call(tool, { ...args, feeRate: COMMIT_RATE });
    expect(res.isError, res.text).toBe(false);
    expect(res.json.reveal.feeRate).toBe(COMMIT_RATE);
    expect(res.json.feeRateNote).toBeUndefined();
  });

  it("an explicit rate above the ceiling is refused before anything is broadcast", async () => {
    const res = await call(tool, { ...args, feeRate: 11 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain(`above the reveal ceiling of ${COMMIT_RATE} sat/vB`);
    expect(res.text).toContain(`Retry with feeRate ${COMMIT_RATE} or lower`);
    expect(broadcastHexes).toHaveLength(0);
  });

  it("a revealAmount that cannot pay 1 sat/vB is refused", async () => {
    const res = await call(tool, { ...args, revealAmount: 600 });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("cannot pay a reveal even at 1 sat/vB");
    expect(broadcastHexes).toHaveLength(0);
  });
});

// The quote cannot know the parent's index, which changes the parent tag's
// length (0 to 4 index bytes) and can push the leaf script past the 253-byte
// CompactSize boundary. It must be an upper bound for any parent.
describe("estimate_child_inscription_fee is an upper bound for any parent index", () => {
  const PARENT_INDEXES = [0, 1, 255, 256, 65_535, 65_536, 16_777_215, 16_777_216, 4_294_967_295];
  const FEE_RATE = 50;

  function leafLength(size: number, index: number) {
    const script = deriveChildRevealScript({
      inscription: { contentType, body: new Uint8Array(size).fill(65) },
      parentInscriptionId: `${"b".repeat(64)}i${index}`,
      senderPubKey: btcKey.publicKeyBytes,
      network: "mainnet",
    });
    return script.tapLeafScript![0][1].length - 1;
  }

  // Bodies whose leaf script is under 253 bytes with an i0 parent and at or
  // over it with a 4-byte index, plus sizes around them.
  const crossing = Array.from({ length: 200 }, (_, i) => i + 100).filter(
    (size) => leafLength(size, 0) < 253 && leafLength(size, 4_294_967_295) >= 253
  );
  const BODY_SIZES = [10, ...crossing, 1000, 10_000];

  it("covers bodies where the parent index moves the leaf script across 253 bytes", () => {
    expect(crossing.length).toBeGreaterThan(0);
  });

  it.each(BODY_SIZES)("%i-byte body", async (size) => {
    const body = new Uint8Array(size).fill(65);
    const res = await call("estimate_child_inscription_fee", {
      contentType,
      contentBase64: Buffer.from(body).toString("base64"),
      feeRate: FEE_RATE,
    });
    expect(res.isError, res.text).toBe(false);
    for (const index of PARENT_INDEXES) {
      const parentInscriptionId = `${"b".repeat(64)}i${index}`;
      const locked = buildChildCommitTransaction({
        utxos,
        inscription: { contentType, body },
        parentInscriptionId,
        feeRate: FEE_RATE,
        senderPubKey: btcKey.publicKeyBytes,
        senderAddress: btcKey.address,
        network: "mainnet",
      });
      const realRevealFee = Math.ceil(
        estimateChildRevealVsize(locked.revealScript) * FEE_RATE
      );
      expect(res.json.fees.revealFee).toBeGreaterThanOrEqual(realRevealFee);
      expect(res.json.fees.revealAmount).toBeGreaterThanOrEqual(locked.revealAmount);
    }
  });
});
