import fs from "fs/promises";
import path from "path";
import os from "os";
import type { EncryptedData } from "./encryption.js";
import type { Network } from "../config/networks.js";

/**
 * Storage directory location
 * Migrated from ~/.stx402/ to ~/.aibtc/ in v1.0.0
 */
const OLD_STORAGE_DIR = path.join(os.homedir(), ".stx402");
const STORAGE_DIR = path.join(os.homedir(), ".aibtc");
const WALLETS_DIR = path.join(STORAGE_DIR, "wallets");
const WALLET_INDEX_FILE = path.join(STORAGE_DIR, "wallets.json");
const CONFIG_FILE = path.join(STORAGE_DIR, "config.json");

/**
 * Migrate storage from ~/.stx402/ to ~/.aibtc/ (one-time migration)
 */
async function migrateStorage(): Promise<void> {
  try {
    const oldExists = await fs.access(OLD_STORAGE_DIR).then(() => true).catch(() => false);
    const newExists = await fs.access(STORAGE_DIR).then(() => true).catch(() => false);
    if (oldExists && !newExists) {
      await fs.rename(OLD_STORAGE_DIR, STORAGE_DIR);
      console.error(`Migrated wallet storage from ${OLD_STORAGE_DIR} to ${STORAGE_DIR}`);
    }
  } catch (error) {
    console.error(`Failed to migrate storage directory: ${error}`);
  }
}

/**
 * Common address fields for wallet-related types.
 */
export interface WalletAddresses {
  /** Stacks L2 address */
  address: string;
  /** Bitcoin L1 address (P2WPKH - native SegWit) */
  btcAddress?: string;
  /** Bitcoin L1 Taproot address (P2TR - for receiving inscriptions) */
  taprootAddress?: string;
  /** Sponsor relay API key (optional, per-wallet) */
  sponsorApiKey?: string;
}

/**
 * Wallet metadata (stored in index, no sensitive data)
 */
export interface WalletMetadata extends WalletAddresses {
  id: string;
  name: string;
  network: Network;
  createdAt: string;
  lastUsed?: string;
}

/**
 * Wallet index file structure
 */
export interface WalletIndex {
  version: number;
  wallets: WalletMetadata[];
}

/**
 * App configuration
 */
export interface AppConfig {
  version: number;
  activeWalletId: string | null;
  autoLockTimeout: number; // Minutes, 0 = never
  hiroApiKey?: string;
  stacksApiUrl?: string;
  /** The network stacksApiUrl serves; it is not used for the other one. */
  stacksApiUrlNetwork?: Network;
  /** Set by inbox_auto_reply_configure; unset means auto-reply was never configured. */
  inboxAutoReply?: {
    enabled: boolean;
    model: string;
    systemPrompt: string;
  };
}

/**
 * Keystore file structure (contains encrypted mnemonic)
 */
export interface KeystoreFile {
  version: number;
  encrypted: EncryptedData;
  addressIndex: number; // BIP44 address index
}

const CURRENT_INDEX_VERSION = 1;
const CURRENT_CONFIG_VERSION = 1;

/**
 * Get storage directory path
 */
export function getStorageDir(): string {
  return STORAGE_DIR;
}

/**
 * Check if storage directory exists
 */
export async function storageExists(): Promise<boolean> {
  try {
    await fs.access(STORAGE_DIR);
    return true;
  } catch {
    return false;
  }
}

/**
 * Initialize storage directory structure
 */
export async function initializeStorage(): Promise<void> {
  await migrateStorage();
  // Create directories
  await fs.mkdir(WALLETS_DIR, { recursive: true, mode: 0o700 });

  // Create wallet index if it doesn't exist
  try {
    await fs.access(WALLET_INDEX_FILE);
  } catch {
    const defaultIndex: WalletIndex = {
      version: CURRENT_INDEX_VERSION,
      wallets: [],
    };
    await writeWalletIndex(defaultIndex);
  }

  // Create config if it doesn't exist
  try {
    await fs.access(CONFIG_FILE);
  } catch {
    const defaultConfig: AppConfig = {
      version: CURRENT_CONFIG_VERSION,
      activeWalletId: null,
      autoLockTimeout: 15, // 15 minutes default
    };
    await writeAppConfig(defaultConfig);
  }
}

/**
 * Read wallet index
 */
export async function readWalletIndex(): Promise<WalletIndex> {
  // Only a missing file is an empty index. A corrupt or unreadable one must
  // surface: the next write would otherwise replace it with an empty list.
  let content: string;
  try {
    content = await fs.readFile(WALLET_INDEX_FILE, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      version: CURRENT_INDEX_VERSION,
      wallets: [],
    };
  }
  try {
    return JSON.parse(content) as WalletIndex;
  } catch {
    throw new Error(`${WALLET_INDEX_FILE} is not valid JSON. Fix or restore it; it was not overwritten.`);
  }
}

/**
 * Write wallet index (atomic write with temp file)
 */
export async function writeWalletIndex(index: WalletIndex): Promise<void> {
  const tempFile = `${WALLET_INDEX_FILE}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(index, null, 2), {
    mode: 0o600,
  });
  await fs.rename(tempFile, WALLET_INDEX_FILE);
}

/**
 * Read app config
 */
export async function readAppConfig(): Promise<AppConfig> {
  // As readWalletIndex: a corrupt config holds the active wallet and API keys.
  let content: string;
  try {
    content = await fs.readFile(CONFIG_FILE, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      version: CURRENT_CONFIG_VERSION,
      activeWalletId: null,
      autoLockTimeout: 15,
    };
  }
  try {
    return JSON.parse(content) as AppConfig;
  } catch {
    throw new Error(`${CONFIG_FILE} is not valid JSON. Fix or restore it; it was not overwritten.`);
  }
}

/**
 * Write app config (atomic write)
 */
export async function writeAppConfig(config: AppConfig): Promise<void> {
  const tempFile = `${CONFIG_FILE}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(config, null, 2), {
    mode: 0o600,
  });
  await fs.rename(tempFile, CONFIG_FILE);
}

/**
 * Directory of one wallet. The id can come from tool input and this path is
 * read, written and recursively deleted, so it must be a single path segment.
 */
function getWalletDir(walletId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(walletId)) {
    throw new Error(`Invalid wallet id: ${JSON.stringify(walletId)}`);
  }
  return path.join(WALLETS_DIR, walletId);
}

/**
 * Get keystore file path for a wallet
 */
export function getKeystorePath(walletId: string): string {
  return path.join(getWalletDir(walletId), "keystore.json");
}

/**
 * Read keystore for a wallet
 */
export async function readKeystore(walletId: string): Promise<KeystoreFile> {
  const keystorePath = getKeystorePath(walletId);
  const content = await fs.readFile(keystorePath, "utf8");
  return JSON.parse(content) as KeystoreFile;
}

/**
 * Write keystore for a wallet (creates directory if needed)
 */
export async function writeKeystore(
  walletId: string,
  keystore: KeystoreFile
): Promise<void> {
  const walletDir = getWalletDir(walletId);
  await fs.mkdir(walletDir, { recursive: true, mode: 0o700 });

  const keystorePath = getKeystorePath(walletId);
  const tempFile = `${keystorePath}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(keystore, null, 2), {
    mode: 0o600,
  });
  await fs.rename(tempFile, keystorePath);
}

/**
 * Delete a wallet directory and its contents
 */
export async function deleteWalletStorage(walletId: string): Promise<void> {
  const walletDir = getWalletDir(walletId);
  await fs.rm(walletDir, { recursive: true, force: true });
}

/**
 * Update wallet metadata in index
 */
export async function updateWalletMetadata(
  walletId: string,
  updates: Partial<WalletMetadata>
): Promise<void> {
  const index = await readWalletIndex();
  const walletIndex = index.wallets.findIndex((w) => w.id === walletId);

  if (walletIndex === -1) {
    throw new Error(`Wallet not found: ${walletId}`);
  }

  index.wallets[walletIndex] = {
    ...index.wallets[walletIndex],
    ...updates,
  };

  await writeWalletIndex(index);
}

/**
 * Add wallet to index
 */
export async function addWalletToIndex(wallet: WalletMetadata): Promise<void> {
  const index = await readWalletIndex();
  index.wallets.push(wallet);
  await writeWalletIndex(index);
}

/**
 * Remove wallet from index
 */
export async function removeWalletFromIndex(walletId: string): Promise<void> {
  const index = await readWalletIndex();
  index.wallets = index.wallets.filter((w) => w.id !== walletId);
  await writeWalletIndex(index);
}

/**
 * Backup keystore file for a wallet (atomic: temp write + rename)
 */
export async function backupKeystore(walletId: string): Promise<void> {
  const keystorePath = getKeystorePath(walletId);
  const backupPath = `${keystorePath}.backup`;
  const tempPath = `${backupPath}.tmp`;
  await fs.copyFile(keystorePath, tempPath);
  await fs.chmod(tempPath, 0o600);
  await fs.rename(tempPath, backupPath);
}

/**
 * Restore keystore from backup (atomic: temp write + rename, then delete backup)
 */
export async function restoreKeystoreBackup(walletId: string): Promise<void> {
  const keystorePath = getKeystorePath(walletId);
  const backupPath = `${keystorePath}.backup`;
  const tempPath = `${keystorePath}.tmp`;
  await fs.copyFile(backupPath, tempPath);
  await fs.chmod(tempPath, 0o600);
  await fs.rename(tempPath, keystorePath);
  await fs.unlink(backupPath);
}

/**
 * Delete keystore backup file (idempotent — ignores missing file)
 */
export async function deleteKeystoreBackup(walletId: string): Promise<void> {
  const keystorePath = getKeystorePath(walletId);
  const backupPath = `${keystorePath}.backup`;
  try {
    await fs.unlink(backupPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
}

// ============================================================================
// Hiro API Key Management (in-memory cached)
// ============================================================================

let _cachedHiroApiKey: string | null | undefined = undefined; // undefined = not yet loaded

/**
 * Get stored Hiro API key (cached in memory after first read).
 * Returns empty string if no key is stored.
 */
export async function getHiroApiKey(): Promise<string> {
  if (_cachedHiroApiKey !== undefined) return _cachedHiroApiKey || "";
  const config = await readAppConfig();
  _cachedHiroApiKey = config.hiroApiKey || null;
  return _cachedHiroApiKey || "";
}

/**
 * Save Hiro API key to config and update in-memory cache.
 */
export async function setHiroApiKey(key: string): Promise<void> {
  const config = await readAppConfig();
  config.hiroApiKey = key;
  await writeAppConfig(config);
  _cachedHiroApiKey = key;
}

/**
 * Remove Hiro API key from config and clear in-memory cache.
 */
export async function clearHiroApiKey(): Promise<void> {
  const config = await readAppConfig();
  delete config.hiroApiKey;
  await writeAppConfig(config);
  _cachedHiroApiKey = null;
}

// ============================================================================
// Custom Stacks API URL Management (in-memory cached)
// ============================================================================

// undefined = not yet loaded; null = none stored.
let _cachedStacksApiUrl: { url: string; network: Network | null } | null | undefined = undefined;

/**
 * The custom Stacks API URL for `network`, or "" when none is stored for it.
 * A node serves one chain, so a URL set while on testnet is not used for the
 * mainnet-pinned tools (Legion, At Stake), and the other way round. A URL
 * stored before the network was recorded serves the server's NETWORK, the
 * only network it could have been set for.
 */
export async function getStacksApiUrl(network: Network): Promise<string> {
  if (_cachedStacksApiUrl === undefined) {
    const config = await readAppConfig();
    _cachedStacksApiUrl = config.stacksApiUrl
      ? { url: config.stacksApiUrl, network: config.stacksApiUrlNetwork ?? null }
      : null;
  }
  if (!_cachedStacksApiUrl) return "";
  const serves = _cachedStacksApiUrl.network ?? serverNetwork();
  return serves === network ? _cachedStacksApiUrl.url : "";
}

/** The server's configured network (NETWORK env, default mainnet). */
function serverNetwork(): Network {
  return process.env.NETWORK === "testnet" ? "testnet" : "mainnet";
}

/**
 * Save the custom Stacks API URL for `network` to config and update the cache.
 */
export async function setStacksApiUrl(url: string, network: Network): Promise<void> {
  const config = await readAppConfig();
  config.stacksApiUrl = url;
  config.stacksApiUrlNetwork = network;
  await writeAppConfig(config);
  _cachedStacksApiUrl = { url, network };
}

/**
 * Remove custom Stacks API URL for `network` from config and clear in-memory cache.
 * Returns true if a URL for `network` was stored and cleared, false otherwise.
 */
export async function clearStacksApiUrl(network: Network): Promise<boolean> {
  if (!(await getStacksApiUrl(network))) return false;
  const config = await readAppConfig();
  delete config.stacksApiUrl;
  delete config.stacksApiUrlNetwork;
  await writeAppConfig(config);
  _cachedStacksApiUrl = null;
  return true;
}
