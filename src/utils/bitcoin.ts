import { mnemonicToSeedSync } from "@scure/bip39";
import { HDKey } from "@scure/bip32";
import * as btc from "@scure/btc-signer";
import type { Network } from "../config/networks.js";

/**
 * Bitcoin address derivation result
 */
export interface BitcoinAddress {
  /**
   * Native SegWit address (bc1q... for mainnet, tb1q... for testnet)
   */
  address: string;
  /**
   * Compressed public key as hex string
   */
  publicKey: string;
}

/**
 * Taproot address derivation result
 */
export interface TaprootAddress {
  /**
   * Taproot address (bc1p... for mainnet, tb1p... for testnet)
   */
  address: string;
  /**
   * Internal public key (x-only, 32 bytes) as hex string
   */
  internalPubKey: string;
}

/**
 * Taproot key pair derivation result (includes private key for signing)
 *
 * SECURITY: This interface exposes the private key as Uint8Array.
 * The private key should:
 * - NEVER be serialized to hex string
 * - NEVER be logged or stored persistently
 * - Only be held in memory during signing operations
 * - Be cleared after use (session lock)
 */
export interface TaprootKeyPair extends TaprootAddress {
  /**
   * Private key as raw bytes (32 bytes)
   * SECURITY: Never serialize. Use only for Taproot signing.
   */
  privateKey: Uint8Array;
  /**
   * Internal public key as raw bytes (32 bytes, x-only)
   * Used for building Taproot transactions.
   */
  internalPubKeyBytes: Uint8Array;
}

/**
 * Nostr key pair derivation result (includes private key for NIP-01 event signing)
 *
 * Derived via NIP-06 path m/44'/1237'/0'/0/0 (coin type 1237 per SLIP-44).
 *
 * SECURITY: This interface exposes the private key as Uint8Array.
 * The private key should:
 * - NEVER be serialized to hex string
 * - NEVER be logged or stored persistently
 * - Only be held in memory during signing operations
 * - Be cleared after use (session lock)
 */
export interface NostrKeyPair {
  /**
   * Private key as raw bytes (32 bytes) for BIP-340 Schnorr signing.
   * SECURITY: Never serialize. Use only for Nostr event signing.
   */
  privateKey: Uint8Array;
  /**
   * Public key as x-only bytes (32 bytes, no 02/03 prefix).
   * This is the Nostr public key used in NIP-01 events.
   */
  publicKey: Uint8Array;
}

/**
 * Bitcoin key pair derivation result (includes private key for signing)
 *
 * SECURITY: This interface exposes the private key as Uint8Array.
 * The private key should:
 * - NEVER be serialized to WIF or hex string
 * - NEVER be logged or stored persistently
 * - Only be held in memory during signing operations
 * - Be cleared after use (session lock)
 */
export interface BitcoinKeyPair extends BitcoinAddress {
  /**
   * Private key as raw bytes (32 bytes)
   * SECURITY: Never serialize to WIF/hex. Use only for signing.
   */
  privateKey: Uint8Array;
  /**
   * Public key as raw bytes (33 bytes compressed)
   * Used for building P2WPKH transactions.
   */
  publicKeyBytes: Uint8Array;
}

/**
 * Derive Bitcoin L1 native SegWit address from BIP39 mnemonic
 *
 * Follows BIP84 derivation path:
 * - Mainnet: m/84'/0'/0'/0/0 (coin type 0)
 * - Testnet: m/84'/1'/0'/0/0 (coin type 1)
 *
 * Returns native SegWit (P2WPKH) address:
 * - Mainnet: bc1q... prefix
 * - Testnet: tb1q... prefix
 *
 * Security: Only returns address and public key. Private key is never exposed.
 *
 * @param mnemonic - BIP39 mnemonic phrase (12 or 24 words)
 * @param network - Network to derive address for ('mainnet' | 'testnet')
 * @returns Bitcoin address and public key
 *
 * @example
 * ```typescript
 * const { address, publicKey } = deriveBitcoinAddress(mnemonic, 'mainnet');
 * console.log(address); // bc1q...
 * console.log(publicKey); // 02... or 03... (33 bytes compressed)
 * ```
 */
export function deriveBitcoinAddress(
  mnemonic: string,
  network: Network
): BitcoinAddress {
  // Convert mnemonic to seed
  const seed = mnemonicToSeedSync(mnemonic);

  // Create master key from seed
  const masterKey = HDKey.fromMasterSeed(seed);

  // BIP84 derivation path
  // m / purpose' / coin_type' / account' / change / address_index
  // Purpose: 84 (native SegWit)
  // Coin type: 0 (Bitcoin mainnet) or 1 (Bitcoin testnet)
  // Account: 0 (first account)
  // Change: 0 (external/receiving addresses)
  // Address index: 0 (first address)
  const coinType = network === "mainnet" ? 0 : 1;
  const derivationPath = `m/84'/${coinType}'/0'/0/0`;

  // Derive key at path
  const derivedKey = masterKey.derive(derivationPath);

  if (!derivedKey.publicKey) {
    throw new Error("Failed to derive public key");
  }

  // Get compressed public key
  const publicKey = Buffer.from(derivedKey.publicKey).toString("hex");

  // Create native SegWit (P2WPKH) address
  const p2wpkh = btc.p2wpkh(derivedKey.publicKey, btc.NETWORK);

  if (!p2wpkh.address) {
    throw new Error("Failed to generate address");
  }

  // For testnet, we need to use testnet network params
  let address: string;
  if (network === "testnet") {
    // Use testnet network params
    const testnetP2wpkh = btc.p2wpkh(derivedKey.publicKey, btc.TEST_NETWORK);
    if (!testnetP2wpkh.address) {
      throw new Error("Failed to generate testnet address");
    }
    address = testnetP2wpkh.address;
  } else {
    address = p2wpkh.address;
  }

  return {
    address,
    publicKey,
  };
}

/**
 * Derive Bitcoin L1 key pair from BIP39 mnemonic (includes private key for signing)
 *
 * Follows BIP84 derivation path:
 * - Mainnet: m/84'/0'/0'/0/0 (coin type 0)
 * - Testnet: m/84'/1'/0'/0/0 (coin type 1)
 *
 * Returns native SegWit (P2WPKH) address and key pair:
 * - Mainnet: bc1q... prefix
 * - Testnet: tb1q... prefix
 *
 * SECURITY WARNING: This function returns the private key as Uint8Array.
 * - NEVER serialize the private key to WIF or hex string
 * - NEVER log or store the private key persistently
 * - Only hold in memory during signing operations
 * - Clear from memory when wallet is locked
 *
 * @param mnemonic - BIP39 mnemonic phrase (12 or 24 words)
 * @param network - Network to derive keys for ('mainnet' | 'testnet')
 * @returns Bitcoin address, public key, and private key (Uint8Array)
 *
 * @example
 * ```typescript
 * const { address, publicKey, privateKey } = deriveBitcoinKeyPair(mnemonic, 'mainnet');
 * console.log(address); // bc1q...
 * console.log(publicKey); // 02... or 03... (33 bytes compressed)
 * // privateKey is Uint8Array(32) - use for signing, never serialize
 * ```
 */
export function deriveBitcoinKeyPair(
  mnemonic: string,
  network: Network
): BitcoinKeyPair {
  // Convert mnemonic to seed
  const seed = mnemonicToSeedSync(mnemonic);

  // Create master key from seed
  const masterKey = HDKey.fromMasterSeed(seed);

  // BIP84 derivation path
  // m / purpose' / coin_type' / account' / change / address_index
  // Purpose: 84 (native SegWit)
  // Coin type: 0 (Bitcoin mainnet) or 1 (Bitcoin testnet)
  // Account: 0 (first account)
  // Change: 0 (external/receiving addresses)
  // Address index: 0 (first address)
  const coinType = network === "mainnet" ? 0 : 1;
  const derivationPath = `m/84'/${coinType}'/0'/0/0`;

  // Derive key at path
  const derivedKey = masterKey.derive(derivationPath);

  if (!derivedKey.publicKey) {
    throw new Error("Failed to derive public key");
  }

  if (!derivedKey.privateKey) {
    throw new Error("Failed to derive private key");
  }

  // Get compressed public key as hex string and bytes
  const publicKeyBytes = new Uint8Array(derivedKey.publicKey);
  const publicKey = Buffer.from(derivedKey.publicKey).toString("hex");

  // Get private key as Uint8Array (never convert to WIF/hex)
  const privateKey = new Uint8Array(derivedKey.privateKey);

  // Create native SegWit (P2WPKH) address
  const btcNetwork = network === "testnet" ? btc.TEST_NETWORK : btc.NETWORK;
  const p2wpkh = btc.p2wpkh(derivedKey.publicKey, btcNetwork);

  if (!p2wpkh.address) {
    throw new Error("Failed to generate address");
  }

  return {
    address: p2wpkh.address,
    publicKey,
    privateKey,
    publicKeyBytes,
  };
}

/**
 * Derive Bitcoin L1 Taproot address from BIP39 mnemonic
 *
 * Follows BIP86 derivation path:
 * - Mainnet: m/86'/0'/0'/0/0 (coin type 0)
 * - Testnet: m/86'/1'/0'/0/0 (coin type 1)
 *
 * Returns Taproot (P2TR) address:
 * - Mainnet: bc1p... prefix
 * - Testnet: tb1p... prefix
 *
 * Security: Only returns address and internal public key. Private key is never exposed.
 *
 * @param mnemonic - BIP39 mnemonic phrase (12 or 24 words)
 * @param network - Network to derive address for ('mainnet' | 'testnet')
 * @returns Taproot address and internal public key
 *
 * @example
 * ```typescript
 * const { address, internalPubKey } = deriveTaprootAddress(mnemonic, 'mainnet');
 * console.log(address); // bc1p...
 * console.log(internalPubKey); // 32-byte x-only pubkey (hex)
 * ```
 */
export function deriveTaprootAddress(
  mnemonic: string,
  network: Network
): TaprootAddress {
  // Convert mnemonic to seed
  const seed = mnemonicToSeedSync(mnemonic);

  // Create master key from seed
  const masterKey = HDKey.fromMasterSeed(seed);

  // BIP86 derivation path for Taproot
  // m / purpose' / coin_type' / account' / change / address_index
  // Purpose: 86 (Taproot)
  // Coin type: 0 (Bitcoin mainnet) or 1 (Bitcoin testnet)
  // Account: 0 (first account)
  // Change: 0 (external/receiving addresses)
  // Address index: 0 (first address)
  const coinType = network === "mainnet" ? 0 : 1;
  const derivationPath = `m/86'/${coinType}'/0'/0/0`;

  // Derive key at path
  const derivedKey = masterKey.derive(derivationPath);

  if (!derivedKey.publicKey) {
    throw new Error("Failed to derive public key");
  }

  // Get the network params
  const btcNetwork = network === "testnet" ? btc.TEST_NETWORK : btc.NETWORK;

  // Get x-only internal public key (32 bytes, no prefix)
  // Compressed pubkey is 33 bytes (1 prefix + 32 x-coord), p2tr needs just x-coord
  const xOnlyPubkey = derivedKey.publicKey.slice(1);

  // Create Taproot address (P2TR) using x-only internal key
  const p2tr = btc.p2tr(xOnlyPubkey, undefined, btcNetwork);

  if (!p2tr.address) {
    throw new Error("Failed to generate Taproot address");
  }

  const internalPubKey = Buffer.from(xOnlyPubkey).toString("hex");

  return {
    address: p2tr.address,
    internalPubKey,
  };
}

/**
 * Derive Bitcoin L1 Taproot key pair from BIP39 mnemonic (includes private key for signing)
 *
 * Follows BIP86 derivation path:
 * - Mainnet: m/86'/0'/0'/0/0 (coin type 0)
 * - Testnet: m/86'/1'/0'/0/0 (coin type 1)
 *
 * Returns Taproot (P2TR) address and key pair:
 * - Mainnet: bc1p... prefix
 * - Testnet: tb1p... prefix
 *
 * SECURITY WARNING: This function returns the private key as Uint8Array.
 * - NEVER serialize the private key
 * - NEVER log or store the private key persistently
 * - Only hold in memory during signing operations
 * - Clear from memory when wallet is locked
 *
 * @param mnemonic - BIP39 mnemonic phrase (12 or 24 words)
 * @param network - Network to derive keys for ('mainnet' | 'testnet')
 * @returns Taproot address, internal public key, and private key (Uint8Array)
 *
 * @example
 * ```typescript
 * const { address, internalPubKey, privateKey } = deriveTaprootKeyPair(mnemonic, 'mainnet');
 * console.log(address); // bc1p...
 * console.log(internalPubKey); // 32-byte x-only pubkey (hex)
 * // privateKey is Uint8Array(32) - use for signing, never serialize
 * ```
 */
export function deriveTaprootKeyPair(
  mnemonic: string,
  network: Network
): TaprootKeyPair {
  // Convert mnemonic to seed
  const seed = mnemonicToSeedSync(mnemonic);

  // Create master key from seed
  const masterKey = HDKey.fromMasterSeed(seed);

  // BIP86 derivation path for Taproot
  // m / purpose' / coin_type' / account' / change / address_index
  // Purpose: 86 (Taproot)
  // Coin type: 0 (Bitcoin mainnet) or 1 (Bitcoin testnet)
  // Account: 0 (first account)
  // Change: 0 (external/receiving addresses)
  // Address index: 0 (first address)
  const coinType = network === "mainnet" ? 0 : 1;
  const derivationPath = `m/86'/${coinType}'/0'/0/0`;

  // Derive key at path
  const derivedKey = masterKey.derive(derivationPath);

  if (!derivedKey.publicKey) {
    throw new Error("Failed to derive public key");
  }

  if (!derivedKey.privateKey) {
    throw new Error("Failed to derive private key");
  }

  // Get the network params
  const btcNetwork = network === "testnet" ? btc.TEST_NETWORK : btc.NETWORK;

  // Get x-only internal public key (32 bytes, no prefix)
  // Compressed pubkey is 33 bytes (1 prefix + 32 x-coord), p2tr needs just x-coord
  const xOnlyPubkey = derivedKey.publicKey.slice(1);
  const internalPubKeyBytes = new Uint8Array(xOnlyPubkey);
  const internalPubKey = Buffer.from(xOnlyPubkey).toString("hex");

  // Get private key as Uint8Array (never convert to hex)
  const privateKey = new Uint8Array(derivedKey.privateKey);

  // Create Taproot address (P2TR) using x-only internal key
  const p2tr = btc.p2tr(xOnlyPubkey, undefined, btcNetwork);

  if (!p2tr.address) {
    throw new Error("Failed to generate Taproot address");
  }

  return {
    address: p2tr.address,
    internalPubKey,
    privateKey,
    internalPubKeyBytes,
  };
}

/**
 * Derive Nostr key pair from BIP39 mnemonic using NIP-06 derivation path
 *
 * Follows NIP-06 derivation path:
 * - m/44'/1237'/0'/0/0 (coin type 1237 per SLIP-44, same for mainnet and testnet)
 *
 * Returns x-only public key and raw private key for BIP-340 Schnorr signing:
 * - publicKey: 32 bytes (x-coordinate only, no 02/03 prefix)
 * - privateKey: 32 bytes (raw scalar)
 *
 * SECURITY WARNING: This function returns the private key as Uint8Array.
 * - NEVER serialize the private key to hex string
 * - NEVER log or store the private key persistently
 * - Only hold in memory during signing operations
 * - Clear from memory when wallet is locked
 *
 * @param mnemonic - BIP39 mnemonic phrase (12 or 24 words)
 * @param network - Network parameter (unused for Nostr; path is network-independent)
 * @returns Nostr x-only public key and private key (both Uint8Array)
 *
 * @example
 * ```typescript
 * const { publicKey, privateKey } = deriveNostrKeyPair(mnemonic, 'mainnet');
 * // publicKey is Uint8Array(32) - x-only Nostr public key
 * // privateKey is Uint8Array(32) - use for Schnorr signing, never serialize
 * ```
 */
export function deriveNostrKeyPair(
  mnemonic: string,
  _network: Network
): NostrKeyPair {
  // Convert mnemonic to seed
  const seed = mnemonicToSeedSync(mnemonic);

  // Create master key from seed
  const masterKey = HDKey.fromMasterSeed(seed);

  // NIP-06 derivation path for Nostr
  // m / purpose' / coin_type' / account' / change / address_index
  // Purpose: 44 (BIP44)
  // Coin type: 1237 (Nostr, per SLIP-44 — same for all networks)
  // Account: 0 (first account)
  // Change: 0 (external)
  // Address index: 0 (first key)
  const derivationPath = "m/44'/1237'/0'/0/0";

  // Derive key at path
  const derivedKey = masterKey.derive(derivationPath);

  if (!derivedKey.publicKey) {
    throw new Error("Failed to derive Nostr public key");
  }

  if (!derivedKey.privateKey) {
    throw new Error("Failed to derive Nostr private key");
  }

  // Get x-only public key (32 bytes, strip 02/03 prefix from 33-byte compressed key)
  const publicKey = new Uint8Array(derivedKey.publicKey.slice(1));

  // Get private key as Uint8Array (never convert to hex)
  const privateKey = new Uint8Array(derivedKey.privateKey);

  return {
    privateKey,
    publicKey,
  };
}

/**
 * Decode a Bitcoin address into the `{ version, hashbytes }` pox-addr tuple used by
 * Stacks contracts (sBTC withdrawals, PoX signer-manager payout addresses).
 */
export function btcAddressToPoxAddr(
  address: string,
  network: Network
): { version: number; hashbytesHex: string } {
  const decoded = btc
    .Address(network === "mainnet" ? btc.NETWORK : btc.TEST_NETWORK)
    .decode(address);

  if (decoded.type === "tr" && decoded.pubkey) {
    return { version: 0x06, hashbytesHex: Buffer.from(decoded.pubkey).toString("hex") };
  }

  switch (decoded.type) {
    case "pkh":
      return { version: 0x00, hashbytesHex: Buffer.from(decoded.hash).toString("hex") };
    case "sh":
      return { version: 0x01, hashbytesHex: Buffer.from(decoded.hash).toString("hex") };
    case "wpkh":
      return { version: 0x04, hashbytesHex: Buffer.from(decoded.hash).toString("hex") };
    case "wsh":
      return { version: 0x05, hashbytesHex: Buffer.from(decoded.hash).toString("hex") };
    default:
      throw new Error(
        "Unsupported BTC address type. Supported: P2PKH, P2SH, P2WPKH, P2WSH, P2TR."
      );
  }
}

/**
 * Whether a string is an inscription id: a 64-char lowercase hex txid, "i",
 * then the inscription's index in that transaction (digits).
 */
export function isInscriptionId(id: string): boolean {
  if (id.length < 66 || id[64] !== "i") return false;
  const isHex = (c: string) => (c >= "0" && c <= "9") || (c >= "a" && c <= "f");
  const isDigit = (c: string) => c >= "0" && c <= "9";
  return [...id.slice(0, 64)].every(isHex) && [...id.slice(65)].every(isDigit);
}
