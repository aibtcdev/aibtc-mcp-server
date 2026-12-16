/**
 * Message Signing Tools
 *
 * These tools provide message signing capabilities for agent identity and authentication:
 *
 * SIP-018 (Structured Data Signing):
 * - sip018_sign: Sign structured Clarity data (SIP-018 standard)
 * - sip018_verify: Verify SIP-018 signature and recover signer
 * - sip018_hash: Compute SIP-018 message hash without signing
 *
 * Stacks Message Signing (SIWS-Compatible):
 * - stacks_sign_message: Sign plain text messages with Stacks prefix
 * - stacks_verify_message: Verify message signature and recover signer
 *
 * Bitcoin Message Signing (BIP-137 / BIP-322):
 * - btc_sign_message: Sign messages with Bitcoin private key (BIP-137 for legacy, BIP-322 for bc1q/bc1p)
 * - btc_verify_message: Verify Bitcoin message signatures (auto-detects BIP-137 vs BIP-322)
 *
 * Nostr Event Signing (NIP-01):
 * - nostr_sign_event: Sign a Nostr event with BIP-340 Schnorr using the NIP-06 derived key (default) or a custom keySource
 *
 * SIP-018 signatures can be verified both off-chain and on-chain by smart contracts.
 * Stacks message signatures are SIWS-compatible for web authentication flows.
 * Bitcoin signatures use BIP-137 format compatible with most Bitcoin wallets.
 * Nostr events are signed with BIP-340 Schnorr and can be published to Nostr relays.
 */

import {
  tupleCV,
  stringAsciiCV,
  stringUtf8CV,
  uintCV,
  intCV,
  principalCV,
  bufferCV,
  listCV,
  noneCV,
  someCV,
  trueCV,
  falseCV,
  type ClarityValue,
} from "@stacks/transactions";
import { hashSha256Sync } from "@stacks/encryption";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import {
  Transaction,
  p2wpkh,
  p2pkh,
  Script,
  SigHash,
  RawWitness,
  Address,
  NETWORK as BTC_MAINNET,
  TEST_NETWORK as BTC_TESTNET,
} from "@scure/btc-signer";
import { parseIntegerHint } from "../transactions/clarity-values.js";
import {
  bip322BuildToSpendTxId,
  encodeVarInt,
} from "../utils/bip322.js";

/**
 * Chain IDs for SIP-018 domain (from SIP-005)
 */
export const CHAIN_IDS = {
  mainnet: 1,
  testnet: 2147483648, // 0x80000000
} as const;

/**
 * SIP-018 structured data prefix as hex.
 * ASCII "SIP018" = 0x534950303138
 * Included in responses to show how the verification hash is constructed.
 */
export const SIP018_MSG_PREFIX = "0x534950303138";

/**
 * Stacks message signing prefix (SIWS-compatible)
 * 'Stacks Signed Message:\n'.length === 23 (0x17 in hex)
 * The hashMessage function from @stacks/encryption applies this internally
 */
export const STACKS_MSG_PREFIX = "\x17Stacks Signed Message:\n";

/**
 * Bitcoin message signing prefix (BIP-137)
 * '\x18Bitcoin Signed Message:\n' where 0x18 = 24 (length of "Bitcoin Signed Message:\n")
 */
export const BITCOIN_MSG_PREFIX = "\x18Bitcoin Signed Message:\n";

/**
 * BIP-137 header byte base values for different address types.
 * The actual header = base + recoveryId (0-3)
 *
 * - 27-30: P2PKH uncompressed
 * - 31-34: P2PKH compressed
 * - 35-38: P2SH-P2WPKH (SegWit wrapped)
 * - 39-42: P2WPKH native SegWit (bech32)
 */
export const BIP137_HEADER_BASE = {
  P2PKH_UNCOMPRESSED: 27,
  P2PKH_COMPRESSED: 31,
  P2SH_P2WPKH: 35,
  P2WPKH: 39,
} as const;

/**
 * Concatenate multiple Uint8Arrays into one.
 */
export function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const totalLen = arrays.reduce((sum, a) => sum + a.length, 0);
  const result = new Uint8Array(totalLen);
  let offset = 0;
  for (const a of arrays) {
    result.set(a, offset);
    offset += a.length;
  }
  return result;
}

/**
 * Write a 32-bit little-endian integer into a buffer.
 */
export function writeUint32LE(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  buf[0] = n & 0xff;
  buf[1] = (n >> 8) & 0xff;
  buf[2] = (n >> 16) & 0xff;
  buf[3] = (n >> 24) & 0xff;
  return buf;
}

/**
 * Write a 64-bit little-endian BigInt into a buffer.
 */
export function writeUint64LE(n: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  let v = n;
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return buf;
}

/**
 * Convert a DER-encoded ECDSA signature to compact (64-byte) format.
 *
 * Bitcoin witness stacks store ECDSA signatures in DER format with a hashtype byte appended.
 * @noble/curves secp256k1.verify() requires compact (64-byte r||s) format in v2.
 *
 * DER format: 30 <total_len> 02 <r_len> [00?] <r_bytes> 02 <s_len> [00?] <s_bytes>
 * The leading 0x00 is padding for high-bit integers (to keep the sign positive).
 */
export function parseDERSignature(der: Uint8Array): Uint8Array {
  if (der[0] !== 0x30) throw new Error("parseDERSignature: expected 0x30 header");
  let pos = 2; // skip 0x30 and total length byte
  if (der[pos] !== 0x02) throw new Error("parseDERSignature: expected 0x02 for r");
  pos++;
  const rLen = der[pos++];
  // Strip optional leading 0x00 padding byte (added when high bit is set)
  const rBytes = der.slice(rLen === 33 ? pos + 1 : pos, pos + rLen);
  pos += rLen;
  if (der[pos] !== 0x02) throw new Error("parseDERSignature: expected 0x02 for s");
  pos++;
  const sLen = der[pos++];
  const sBytes = der.slice(sLen === 33 ? pos + 1 : pos, pos + sLen);

  const compact = new Uint8Array(64);
  compact.set(rBytes.slice(-32), 0);  // r (last 32 bytes, in case rLen < 32)
  compact.set(sBytes.slice(-32), 32); // s (last 32 bytes)
  return compact;
}

// bip322BuildToSpendTxId and bip322Sign are imported from ../utils/bip322.js

/**
 * BIP-322 "simple" verification for P2WPKH (bc1q/tb1q) addresses.
 *
 * Reconstructs the to_sign transaction, computes the BIP143 witness-v0 sighash,
 * verifies the ECDSA signature, and checks the recovered address matches.
 */
export function bip322VerifyP2WPKH(
  message: string,
  signatureBase64: string,
  address: string,
  btcNetwork: typeof BTC_MAINNET
): boolean {
  const sigBytes = new Uint8Array(Buffer.from(signatureBase64, "base64"));
  const witnessItems = RawWitness.decode(sigBytes);

  if (witnessItems.length !== 2) {
    throw new Error(`P2WPKH BIP-322: expected 2 witness items, got ${witnessItems.length}`);
  }

  const ecdsaSigWithHashtype = witnessItems[0];
  const pubkeyBytes = witnessItems[1];

  if (pubkeyBytes.length !== 33) {
    throw new Error(`P2WPKH BIP-322: expected 33-byte compressed pubkey, got ${pubkeyBytes.length}`);
  }

  // Derive scriptPubKey from witness pubkey (for building to_spend)
  const scriptPubKey = p2wpkh(pubkeyBytes, btcNetwork).script;

  // Build to_spend txid using the claimed address's scriptPubKey
  const toSpendTxid = bip322BuildToSpendTxId(message, scriptPubKey);

  // Build the (unsigned) to_sign transaction for sighash computation.
  // allowUnknownOutputs: true is required for the OP_RETURN output in BIP-322 virtual transactions.
  const toSignTx = new Transaction({ version: 0, lockTime: 0, allowUnknownOutputs: true });
  toSignTx.addInput({
    txid: toSpendTxid,
    index: 0,
    sequence: 0,
    witnessUtxo: { amount: 0n, script: scriptPubKey },
  });
  toSignTx.addOutput({ script: Script.encode(["RETURN"]), amount: 0n });

  // Compute BIP143 witness-v0 sighash.
  // scriptCode for P2WPKH is the P2PKH script: OP_DUP OP_HASH160 <hash160(pubkey)> OP_EQUALVERIFY OP_CHECKSIG
  const scriptCode = p2pkh(pubkeyBytes).script;
  const sighash = toSignTx.preimageWitnessV0(0, scriptCode, SigHash.ALL, 0n);

  // Strip hashtype byte from DER signature.
  // @noble/curves secp256k1.verify() in v2 requires compact (64-byte) format, not DER.
  const derSig = ecdsaSigWithHashtype.slice(0, -1);
  const compactSig = parseDERSignature(derSig);

  // Verify ECDSA signature
  const sigValid = secp256k1.verify(compactSig, sighash, pubkeyBytes, { prehash: false });

  if (!sigValid) return false;

  // Derive the Bitcoin address from the witness pubkey and compare to claimed address
  const derivedAddress = p2wpkh(pubkeyBytes, btcNetwork).address;
  return derivedAddress === address;
}

/**
 * BIP-322 "simple" verification for P2TR (bc1p/tb1p) addresses.
 *
 * Reconstructs the to_sign transaction, computes the BIP341 tapscript sighash manually,
 * verifies the Schnorr signature, and checks the pubkey matches the address.
 *
 * BIP341 key-path sighash for SIGHASH_DEFAULT (0x00):
 * tagged_hash("TapSighash", 0x00 || sigMsg)
 * where sigMsg encodes: epoch, hashType, version, locktime, hashPrevouts, hashAmounts,
 * hashScriptPubkeys, hashSequences, hashOutputs, spend_type, input_index.
 */
export function bip322VerifyP2TR(
  message: string,
  signatureBase64: string,
  address: string,
  btcNetwork: typeof BTC_MAINNET
): boolean {
  const sigBytes = new Uint8Array(Buffer.from(signatureBase64, "base64"));
  const witnessItems = RawWitness.decode(sigBytes);

  if (witnessItems.length !== 1) {
    throw new Error(`P2TR BIP-322: expected 1 witness item, got ${witnessItems.length}`);
  }

  const schnorrSig = witnessItems[0];
  if (schnorrSig.length !== 64) {
    throw new Error(`P2TR BIP-322: expected 64-byte Schnorr sig, got ${schnorrSig.length}`);
  }

  // Extract the tweaked output key from the P2TR address.
  // Address().decode() returns decoded.pubkey = the TWEAKED key embedded in the bech32 data.
  // We must NOT call p2tr(decoded.pubkey, ...) — that would apply another TapTweak.
  // Instead, build the scriptPubKey directly: OP_1 (0x51) OP_PUSH32 (0x20) <tweakedKey>
  const decoded = Address(btcNetwork).decode(address);
  if (decoded.type !== "tr") {
    throw new Error(`P2TR BIP-322: address does not decode to P2TR type`);
  }
  const tweakedKey = decoded.pubkey;
  const scriptPubKey = new Uint8Array([0x51, 0x20, ...tweakedKey]);

  // Build to_spend txid
  const toSpendTxid = bip322BuildToSpendTxId(message, scriptPubKey);

  // Compute BIP341 sighash manually for SIGHASH_DEFAULT (0x00) key-path spending.
  //
  // From BIP341:
  //   sighash = tagged_hash("TapSighash", 0x00 || sigMsg)
  //   sigMsg = epoch(1) || hashType(1) || nVersion(4LE) || nLockTime(4LE)
  //          || hashPrevouts(32) || hashAmounts(32) || hashScriptPubkeys(32)
  //          || hashSequences(32) || hashOutputs(32)
  //          || spend_type(1) || input_index(4LE)
  //
  // to_sign values:
  //   version = 0, locktime = 0
  //   1 input: txid=toSpendTxid, vout=0, sequence=0, amount=0n, scriptPubKey=p2tr_script
  //   1 output: amount=0n, script=OP_RETURN (0x6a, 1 byte)

  // hashPrevouts = SHA256(txid_wire_bytes || vout(4LE))
  //
  // @scure/btc-signer stores txid as-is but applies P.bytes(32, true) (reversing) when
  // encoding TxHashIdx for the BIP341 sighash computation. This means the wire-format txid
  // used in hashPrevouts is the reverse of what bip322BuildToSpendTxId returns.
  // We must re-reverse to produce the same bytes that btc-signer uses when signing.
  const txidForHashPrevouts = toSpendTxid.slice().reverse();
  const prevouts = concatBytes(txidForHashPrevouts, writeUint32LE(0));
  const hashPrevouts = hashSha256Sync(prevouts);

  // hashAmounts = SHA256(amount_8LE)  [amount = 0n for our virtual input]
  const amounts = writeUint64LE(0n);
  const hashAmounts = hashSha256Sync(amounts);

  // hashScriptPubkeys = SHA256(varint(scriptPubKey.length) || scriptPubKey)
  const scriptPubKeyWithLen = concatBytes(encodeVarInt(scriptPubKey.length), scriptPubKey);
  const hashScriptPubkeys = hashSha256Sync(scriptPubKeyWithLen);

  // hashSequences = SHA256(sequence_4LE)  [sequence = 0]
  const sequences = writeUint32LE(0);
  const hashSequences = hashSha256Sync(sequences);

  // hashOutputs = SHA256(amount_8LE || varint(script.length) || script)
  // Output: amount=0n, script=Script.encode(['RETURN']) = 0x6a (1 byte)
  const opReturnScript = Script.encode(["RETURN"]);
  const outputBytes = concatBytes(
    writeUint64LE(0n),
    encodeVarInt(opReturnScript.length),
    opReturnScript
  );
  const hashOutputs = hashSha256Sync(outputBytes);

  // sigMsg assembly
  const sigMsg = concatBytes(
    new Uint8Array([0x00]),        // epoch
    new Uint8Array([0x00]),        // hashType = SIGHASH_DEFAULT
    writeUint32LE(0),              // nVersion = 0
    writeUint32LE(0),              // nLockTime = 0
    hashPrevouts,                  // 32 bytes
    hashAmounts,                   // 32 bytes
    hashScriptPubkeys,             // 32 bytes
    hashSequences,                 // 32 bytes
    hashOutputs,                   // 32 bytes
    new Uint8Array([0x00]),        // spend_type = 0 (key-path, no annex)
    writeUint32LE(0)               // input_index = 0
  );

  // tagged_hash("TapSighash", sigMsg) = SHA256(SHA256(tag) || SHA256(tag) || sigMsg)
  const tagBytes = new TextEncoder().encode("TapSighash");
  const tagHash = hashSha256Sync(tagBytes);
  const sighash = hashSha256Sync(concatBytes(tagHash, tagHash, sigMsg));

  // Schnorr verification uses the TWEAKED output key (the one in the scriptPubKey bytes)
  return schnorr.verify(schnorrSig, sighash, tweakedKey);
}

/**
 * BIP-322 "simple" verification — auto-detects P2WPKH vs P2TR from address prefix.
 *
 * @param message - Original plain text message
 * @param signatureBase64 - Base64-encoded BIP-322 "simple" signature
 * @param address - Bitcoin address that allegedly signed the message
 * @param network - 'mainnet' or 'testnet'
 * @returns true if signature is valid for the given address and message
 */
export function bip322Verify(
  message: string,
  signatureBase64: string,
  address: string,
  network: string
): boolean {
  const btcNetwork = network === "mainnet" ? BTC_MAINNET : BTC_TESTNET;

  if (
    address.startsWith("bc1q") ||
    address.startsWith("tb1q")
  ) {
    return bip322VerifyP2WPKH(message, signatureBase64, address, btcNetwork);
  }

  if (
    address.startsWith("bc1p") ||
    address.startsWith("tb1p")
  ) {
    return bip322VerifyP2TR(message, signatureBase64, address, btcNetwork);
  }

  throw new Error(`bip322Verify: unsupported address type for BIP-322: ${address}`);
}

/**
 * Detect whether a decoded signature is BIP-137 or BIP-322.
 * BIP-137: exactly 65 bytes, first byte in range 27-42.
 * BIP-322: everything else (witness-serialized).
 */
export function isBip137Signature(sigBytes: Uint8Array): boolean {
  return sigBytes.length === 65 && sigBytes[0] >= 27 && sigBytes[0] <= 42;
}

/**
 * Get Bitcoin address type from BIP-137 header byte
 */
export function getAddressTypeFromHeader(header: number): string {
  if (header >= 27 && header <= 30) return "P2PKH (uncompressed)";
  if (header >= 31 && header <= 34) return "P2PKH (compressed)";
  if (header >= 35 && header <= 38) return "P2SH-P2WPKH (SegWit wrapped)";
  if (header >= 39 && header <= 42) return "P2WPKH (native SegWit)";
  return "Unknown";
}

/**
 * Extract recovery ID from BIP-137 header byte
 */
export function getRecoveryIdFromHeader(header: number): number {
  if (header >= 27 && header <= 30) return header - 27;
  if (header >= 31 && header <= 34) return header - 31;
  if (header >= 35 && header <= 38) return header - 35;
  if (header >= 39 && header <= 42) return header - 39;
  throw new Error(`Invalid BIP-137 header byte: ${header}`);
}

/**
 * Type guard for explicit Clarity type hint objects.
 * Checks if value is an object with a "type" string property.
 */
export function isTypedValue(value: unknown): value is { type: string; value?: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    typeof (value as { type: unknown }).type === "string"
  );
}

/**
 * Convert a JSON value to a ClarityValue.
 *
 * Supports explicit type hints for typed arguments:
 * - { type: "uint", value: 100 }
 * - { type: "int", value: -50 }
 * - { type: "principal", value: "SP..." }
 * - { type: "ascii", value: "hello" }
 * - { type: "utf8", value: "hello" }
 * - { type: "buff", value: "0x1234" }
 * - { type: "bool", value: true }
 * - { type: "none" }
 * - { type: "some", value: ... }
 * - { type: "list", value: [...] }
 * - { type: "tuple", value: {...} }
 *
 * Also supports implicit conversion:
 * - string -> stringUtf8CV
 * - number -> intCV (signed)
 * - boolean -> trueCV/falseCV
 * - null -> noneCV
 * - array -> listCV
 * - object -> tupleCV (recursively)
 */
export function jsonToClarityValue(value: unknown): ClarityValue {
  // Handle explicit type hints
  if (isTypedValue(value)) {
    switch (value.type) {
      case "uint":
        return uintCV(parseIntegerHint(value.value, "uint"));

      case "int":
        return intCV(parseIntegerHint(value.value, "int"));

      case "principal":
        if (typeof value.value !== "string") {
          throw new Error("principal type requires a string value");
        }
        return principalCV(value.value);

      case "ascii":
        if (typeof value.value !== "string") {
          throw new Error("ascii type requires a string value");
        }
        return stringAsciiCV(value.value);

      case "utf8":
        if (typeof value.value !== "string") {
          throw new Error("utf8 type requires a string value");
        }
        return stringUtf8CV(value.value);

      case "buff":
      case "buffer":
        if (typeof value.value !== "string") {
          throw new Error("buff type requires a hex string value");
        }
        // Support both "0x..."/"0X..." and raw hex. Buffer.from(_, "hex")
        // stops at the first non-hex character and drops an odd trailing
        // nibble, so validate first (same check as parseArgToClarityValue).
        const hexStr = value.value.replace(/^0x/i, "");
        if (!/^([0-9a-f]{2})*$/i.test(hexStr)) {
          throw new Error(`Invalid hex for buff value: "${value.value}"`);
        }
        return bufferCV(Uint8Array.from(Buffer.from(hexStr, "hex")));

      case "bool":
        // Reject non-booleans: a truthy check would hash/sign "false" as true.
        if (typeof value.value !== "boolean") {
          throw new Error("bool type requires a boolean value");
        }
        return value.value ? trueCV() : falseCV();

      case "none":
        return noneCV();

      case "some":
        return someCV(jsonToClarityValue(value.value));

      case "list":
        if (!Array.isArray(value.value)) {
          throw new Error("list type requires an array value");
        }
        return listCV(value.value.map(jsonToClarityValue));

      case "tuple":
        if (typeof value.value !== "object" || value.value === null) {
          throw new Error("tuple type requires an object value");
        }
        const tupleData: { [key: string]: ClarityValue } = {};
        for (const [k, v] of Object.entries(value.value)) {
          tupleData[k] = jsonToClarityValue(v);
        }
        return tupleCV(tupleData);

      default:
        throw new Error(`Unknown type hint: ${value.type}`);
    }
  }

  // Implicit conversion for primitives
  if (value === null || value === undefined) {
    return noneCV();
  }

  if (typeof value === "boolean") {
    return value ? trueCV() : falseCV();
  }

  if (typeof value === "number") {
    // Use intCV for implicit numbers (can be negative); never round
    if (!Number.isInteger(value)) {
      throw new Error(`Cannot convert non-integer number to Clarity int: ${value}`);
    }
    return intCV(BigInt(value));
  }

  if (typeof value === "string") {
    // Default to UTF-8 string
    return stringUtf8CV(value);
  }

  if (Array.isArray(value)) {
    return listCV(value.map(jsonToClarityValue));
  }

  if (typeof value === "object") {
    const tupleData: { [key: string]: ClarityValue } = {};
    for (const [k, v] of Object.entries(value)) {
      tupleData[k] = jsonToClarityValue(v);
    }
    return tupleCV(tupleData);
  }

  throw new Error(`Cannot convert value to ClarityValue: ${typeof value}`);
}

/**
 * Build the standard SIP-018 domain tuple
 */
export function buildDomainCV(
  name: string,
  version: string,
  chainId: number
): ClarityValue {
  return tupleCV({
    name: stringAsciiCV(name),
    version: stringAsciiCV(version),
    "chain-id": uintCV(chainId),
  });
}

