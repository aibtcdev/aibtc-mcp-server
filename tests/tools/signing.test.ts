import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClarityType, cvToString, getAddressFromPrivateKey } from "@stacks/transactions";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import * as btc from "@scure/btc-signer";
import { hex } from "@scure/base";

// Deterministic throwaway keypair for unit tests
const STACKS_PRIVATE_KEY = "01".repeat(32) + "01";
const BTC_PRIVATE_KEY = hex.decode("02".repeat(32));
const BTC_PUBLIC_KEY = secp256k1.getPublicKey(BTC_PRIVATE_KEY, true);
const TAPROOT_PRIVATE_KEY = hex.decode("03".repeat(32));
const TAPROOT_PUBLIC_KEY = schnorr.getPublicKey(TAPROOT_PRIVATE_KEY);
const NOSTR_PRIVATE_KEY = hex.decode("04".repeat(32));
const NOSTR_PUBLIC_KEY = schnorr.getPublicKey(NOSTR_PRIVATE_KEY);

const STACKS_ADDRESS = getAddressFromPrivateKey(STACKS_PRIVATE_KEY, "mainnet");
const BTC_P2WPKH_ADDRESS = btc.p2wpkh(BTC_PUBLIC_KEY, btc.NETWORK).address!;
const BTC_P2TR_ADDRESS = btc.p2tr(TAPROOT_PUBLIC_KEY, undefined, btc.NETWORK).address!;
const BTC_P2PKH_ADDRESS = btc.p2pkh(BTC_PUBLIC_KEY, btc.NETWORK).address!;

interface MockAccount {
  address: string;
  privateKey: string;
  network: "mainnet" | "testnet";
  btcPrivateKey?: Uint8Array;
  btcPublicKey?: Uint8Array;
  btcAddress?: string;
  taprootPrivateKey?: Uint8Array;
  taprootPublicKey?: Uint8Array;
  taprootAddress?: string;
  nostrPrivateKey?: Uint8Array;
  nostrPublicKey?: Uint8Array;
}

const mockGetActiveAccount = vi.fn<() => MockAccount | null>();

vi.mock("../../src/config/networks.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/networks.js")>();
  return { ...actual, NETWORK: "mainnet" };
});

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getActiveAccount: mockGetActiveAccount,
  }),
  requireUnlockedWallet: () => {
    const account = mockGetActiveAccount();
    if (!account) {
      throw new Error(
        "Wallet is not unlocked. Use wallet_unlock first to enable signing."
      );
    }
    return account;
  },
}));

const { jsonToClarityValue, registerSigningTools } = await import(
  "../../src/tools/signing.tools.js"
);

function createAccount(overrides: Partial<MockAccount> = {}): MockAccount {
  return {
    address: STACKS_ADDRESS,
    privateKey: STACKS_PRIVATE_KEY,
    network: "mainnet",
    btcPrivateKey: BTC_PRIVATE_KEY,
    btcPublicKey: BTC_PUBLIC_KEY,
    btcAddress: BTC_P2WPKH_ADDRESS,
    taprootPrivateKey: TAPROOT_PRIVATE_KEY,
    taprootPublicKey: TAPROOT_PUBLIC_KEY,
    taprootAddress: BTC_P2TR_ADDRESS,
    nostrPrivateKey: NOSTR_PRIVATE_KEY,
    nostrPublicKey: NOSTR_PUBLIC_KEY,
    ...overrides,
  };
}

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function setupSigningTools() {
  const tools = new Map<string, Handler>();
  registerSigningTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      tools.set(name, handler);
    },
  } as never);
  return tools;
}

function parseJson(result: { content: Array<{ type: string; text: string }>; isError?: boolean }) {
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

// ============================================================================
// jsonToClarityValue hint & primitive conversion
// ============================================================================

describe("jsonToClarityValue type hints", () => {
  it("keeps real booleans", () => {
    expect(jsonToClarityValue({ type: "bool", value: true }).type).toBe(ClarityType.BoolTrue);
    expect(jsonToClarityValue({ type: "bool", value: false }).type).toBe(ClarityType.BoolFalse);
  });

  // SIP-018 sign/hash take JSON messages; a { type: "bool" } hint must not coerce strings/numbers.
  it.each(["false", "true", 0, 1, ""])("rejects a non-boolean value (%j)", (value) => {
    expect(() => jsonToClarityValue({ type: "bool", value })).toThrow(
      "bool type requires a boolean value"
    );
  });

  it("accepts 0x, 0X and raw hex for buff hints", () => {
    for (const v of ["0xabcd", "0XABCD", "abcd"]) {
      expect(cvToString(jsonToClarityValue({ type: "buff", value: v }))).toBe("0xabcd");
    }
  });

  // buff hints must not silently truncate invalid hex like Buffer.from("12zz", "hex") -> 0x12.
  it.each(["0x12zz", "0x123", "zz", "0x1"])("rejects invalid hex (%j)", (value) => {
    expect(() => jsonToClarityValue({ type: "buff", value })).toThrow("Invalid hex for buff value");
  });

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

// ============================================================================
// SIP-018, SIWS, BIP-137/322, Schnorr, and Nostr signing tools
// ============================================================================

describe("signing tools", () => {
  const originalBlindSign = process.env.AIBTC_ALLOW_BLIND_SIGN;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveAccount.mockReturnValue(createAccount());
    delete process.env.AIBTC_ALLOW_BLIND_SIGN;
  });

  afterEach(() => {
    if (originalBlindSign === undefined) {
      delete process.env.AIBTC_ALLOW_BLIND_SIGN;
    } else {
      process.env.AIBTC_ALLOW_BLIND_SIGN = originalBlindSign;
    }
  });

  it("hashes, signs, and verifies SIP-018 structured data round-trip", async () => {
    const tools = setupSigningTools();
    const message = { action: "vote", amount: { type: "uint", value: "42" } };
    const domain = { name: "TestApp", version: "1.0.0" };

    const hashed = parseJson(await tools.get("sip018_hash")!({ message, domain }));
    const signed = parseJson(await tools.get("sip018_sign")!({ message, domain }));

    expect(signed.signer).toBe(STACKS_ADDRESS);
    expect(signed.hashes.verification).toBe(hashed.hashes.verification);

    const verified = parseJson(
      await tools.get("sip018_verify")!({
        messageHash: signed.hashes.verification,
        signature: signed.signature,
        expectedSigner: STACKS_ADDRESS,
      })
    );
    expect(verified.recoveredAddress).toBe(STACKS_ADDRESS);
    expect(verified.verification.isValid).toBe(true);

    const mismatch = parseJson(
      await tools.get("sip018_verify")!({
        messageHash: signed.hashes.verification,
        signature: signed.signature,
        expectedSigner: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
      })
    );
    expect(mismatch.verification.isValid).toBe(false);
  });

  it("signs and verifies SIWS Stacks messages with or without 0x prefix", async () => {
    const tools = setupSigningTools();
    const signed = parseJson(
      await tools.get("stacks_sign_message")!({ message: "Sign in to AIBTC" })
    );

    expect(signed.signature).toMatch(/^0x[0-9a-f]+$/i);
    expect(signed.signer).toBe(STACKS_ADDRESS);

    for (const sig of [signed.signature as string, (signed.signature as string).slice(2)]) {
      const verified = parseJson(
        await tools.get("stacks_verify_message")!({
          message: "Sign in to AIBTC",
          signature: sig,
          expectedSigner: STACKS_ADDRESS,
        })
      );
      expect(verified.recoveredAddress).toBe(STACKS_ADDRESS);
      expect(verified.signatureValid).toBe(true);
      expect(verified.verification.isFullyValid).toBe(true);
    }
  });

  it("signs and verifies Bitcoin messages across P2WPKH (BIP-322), Taproot (BIP-322), and P2PKH (BIP-137)", async () => {
    const tools = setupSigningTools();

    // P2WPKH (bc1q...)
    const wpkhSig = parseJson(
      await tools.get("btc_sign_message")!({ message: "hello segwit" })
    );
    expect(wpkhSig.format).toBe("BIP-322");
    expect(wpkhSig.address).toBe(BTC_P2WPKH_ADDRESS);
    const wpkhVerified = parseJson(
      await tools.get("btc_verify_message")!({
        message: "hello segwit",
        signature: wpkhSig.signature,
        address: BTC_P2WPKH_ADDRESS,
      })
    );
    expect(wpkhVerified.signatureValid).toBe(true);
    expect(wpkhVerified.verification.isFullyValid).toBe(true);

    const wpkhRecovered = parseJson(
      await tools.get("btc_verify_message")!({
        message: "hello segwit",
        signature: wpkhSig.signature,
      })
    );
    expect(wpkhRecovered.signatureValid).toBe(true);
    expect(wpkhRecovered.recoveredAddress).toBe(BTC_P2WPKH_ADDRESS);

    // Taproot (bc1p...)
    const trSig = parseJson(
      await tools.get("btc_sign_message")!({ message: "hello taproot", addressType: "p2tr" })
    );
    expect(trSig.format).toBe("BIP-322");
    expect(trSig.address).toBe(BTC_P2TR_ADDRESS);
    const trVerified = parseJson(
      await tools.get("btc_verify_message")!({
        message: "hello taproot",
        signature: trSig.signature,
        address: BTC_P2TR_ADDRESS,
      })
    );
    expect(trVerified.signatureValid).toBe(true);
    expect(trVerified.verification.isFullyValid).toBe(true);

    // Legacy P2PKH (1...) -> BIP-137
    mockGetActiveAccount.mockReturnValue(createAccount({ btcAddress: BTC_P2PKH_ADDRESS }));
    const legacySig = parseJson(
      await tools.get("btc_sign_message")!({ message: "hello legacy" })
    );
    expect(legacySig.format).toBe("BIP-137");
    expect(legacySig.address).toBe(BTC_P2PKH_ADDRESS);
    const legacyVerified = parseJson(
      await tools.get("btc_verify_message")!({
        message: "hello legacy",
        signature: legacySig.signature,
        address: BTC_P2PKH_ADDRESS,
      })
    );
    expect(legacyVerified.signatureValid).toBe(true);
    expect(legacyVerified.recoveredAddress).toBe(BTC_P2PKH_ADDRESS);
    expect(legacyVerified.verification.isFullyValid).toBe(true);
  });

  it("gates schnorr_sign_digest behind confirmBlindSign and AIBTC_ALLOW_BLIND_SIGN", async () => {
    const tools = setupSigningTools();
    const digest = "aa".repeat(32);

    const review = parseJson(await tools.get("schnorr_sign_digest")!({ digest }));
    expect(review.digestToReview).toBe(digest);
    expect(review.success).toBeUndefined();

    const blockedEnv = await tools.get("schnorr_sign_digest")!({
      digest,
      confirmBlindSign: true,
    });
    expect(blockedEnv.isError).toBe(true);
    expect(blockedEnv.content[0].text).toContain("AIBTC_ALLOW_BLIND_SIGN=true");

    process.env.AIBTC_ALLOW_BLIND_SIGN = "true";
    const signed = parseJson(
      await tools.get("schnorr_sign_digest")!({ digest, confirmBlindSign: true })
    );
    expect(signed.success).toBe(true);
    expect(
      schnorr.verify(hex.decode(signed.signature), hex.decode(digest), hex.decode(signed.publicKey))
    ).toBe(true);
  });

  it.each([
    ["nostr", hex.encode(NOSTR_PUBLIC_KEY)],
    ["taproot", hex.encode(TAPROOT_PUBLIC_KEY)],
    ["segwit", hex.encode(BTC_PUBLIC_KEY.slice(1))],
  ] as const)("signs NIP-01 Nostr events with keySource '%s'", async (keySource, expectedPubkey) => {
    const tools = setupSigningTools();
    const res = parseJson(
      await tools.get("nostr_sign_event")!({
        kind: 1,
        content: "gm",
        tags: [["t", "aibtc"]],
        created_at: 1_700_000_000,
        keySource,
      })
    );
    expect(res.success).toBe(true);
    expect(res.keySource).toBe(keySource);
    expect(res.npub).toMatch(/^npub1/);
    expect(res.event.pubkey).toBe(expectedPubkey);
    expect(
      schnorr.verify(hex.decode(res.event.sig), hex.decode(res.event.id), hex.decode(expectedPubkey))
    ).toBe(true);
  });

  it("returns an error when signing is called while wallet is locked", async () => {
    mockGetActiveAccount.mockReturnValue(null);
    const tools = setupSigningTools();

    const res = await tools.get("stacks_sign_message")!({ message: "hi" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/wallet_unlock/);
  });
});
