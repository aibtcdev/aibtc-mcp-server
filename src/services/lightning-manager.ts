/**
 * Lightning wallet manager — singleton that parallels WalletManager.
 *
 * Stores an encrypted Lightning mnemonic at ~/.aibtc/lightning/keystore.json
 * and holds the initialized Spark-backed LightningProvider in-memory while
 * the wallet is unlocked.
 */

import fs from "fs/promises";
import path from "path";
import os from "os";
import { generateMnemonic, validateMnemonic } from "@scure/bip39";
import { generateWallet, getStxAddress } from "@stacks/wallet-sdk";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  encrypt,
  decrypt,
  generateWalletId,
  type EncryptedData,
} from "../utils/index.js";
import {
  InvalidPasswordError,
  InvalidMnemonicError,
  WalletError,
} from "../utils/errors.js";
import { NETWORK, type Network } from "../config/networks.js";
import { SparkLightningProvider } from "./lightning/spark-provider.js";
import type { LightningProvider } from "./lightning/provider.js";

const LIGHTNING_DIR = path.join(os.homedir(), ".aibtc", "lightning");
const KEYSTORE_FILE = path.join(LIGHTNING_DIR, "keystore.json");

/**
 * On-disk keystore layout for the Lightning wallet.
 */
interface LightningKeystore {
  version: 1;
  walletId: string;
  name: string;
  network: Network;
  encrypted: EncryptedData;
  createdAt: string;
}

/**
 * In-memory session for an unlocked Lightning wallet.
 */
interface LightningSession {
  walletId: string;
  name: string;
  network: Network;
  provider: SparkLightningProvider;
}

export interface LightningCreateResult {
  walletId: string;
  mnemonic: string;
  depositAddress: string;
  lightningAddress: string | null;
}

export interface LightningImportResult {
  walletId: string;
  depositAddress: string;
  lightningAddress: string | null;
}

/**
 * Outcome of attempting to derive a Lightning wallet from the main wallet's
 * mnemonic during wallet_create / wallet_import.
 *
 * `setup` carries the addresses when a Lightning wallet was created;
 * `skipped` explains why we didn't (existing keystore, unsupported network).
 */
export type LightningUnifiedSetupResult =
  | {
      kind: "setup";
      walletId: string;
      depositAddress: string;
      lightningAddress: string | null;
    }
  | {
      kind: "skipped";
      reason: "existing-lightning-wallet" | "network-unsupported";
      message: string;
    };

export interface LightningUnlockResult {
  walletId: string;
  balanceSats: number;
  lightningAddress: string | null;
}

export interface LightningStatus {
  locked: boolean;
  walletId?: string;
  name?: string;
  network?: Network;
  lightningAddress?: string | null;
  depositAddress?: string;
  balanceSats?: number;
  /** Why the last unlock attempt failed, when the wallet is locked. */
  lastUnlockError?: string;
}

/**
 * Thrown when wallet_unlock's alongside unlock finds a Lightning wallet that
 * was not derived from the main wallet being unlocked.
 */
export class LightningWalletMismatchError extends WalletError {
  constructor() {
    super("The Lightning wallet was not derived from this wallet's mnemonic.");
    this.name = "LightningWalletMismatchError";
  }
}

/** Does `mnemonic` derive the Stacks address `address` (account 0)? */
async function derivesStacksAddress(mnemonic: string, network: Network, address: string): Promise<boolean> {
  const wallet = await generateWallet({ secretKey: mnemonic, password: "" });
  return getStxAddress(wallet.accounts[0], network) === address;
}

/** Close a provider's connections; a failure is logged, the session is already gone. */
function closeProvider(provider: LightningProvider): void {
  provider.close?.().catch((error: unknown) => {
    console.error(`[lightning] closing Spark connections failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

/**
 * Singleton manager for the embedded Lightning wallet.
 */
class LightningManager {
  private static instance: LightningManager;
  private session: LightningSession | null = null;
  /** Bumped by lock(), so an unlock still starting Spark can't revive a locked session. */
  private lockGeneration = 0;
  /** Serializes unlocks (see unlock()). */
  private unlockQueue: Promise<void> = Promise.resolve();
  /** Why the last unlock failed, for lightning_status (cleared on success). */
  private lastUnlockError: string | null = null;

  private constructor() {}

  static getInstance(): LightningManager {
    if (!LightningManager.instance) {
      LightningManager.instance = new LightningManager();
    }
    return LightningManager.instance;
  }

  /**
   * Ensure the ~/.aibtc/lightning directory exists with 0700 perms.
   */
  private async ensureStorage(): Promise<void> {
    await fs.mkdir(LIGHTNING_DIR, { recursive: true, mode: 0o700 });
  }

  private async keystoreExists(): Promise<boolean> {
    try {
      await fs.access(KEYSTORE_FILE);
      return true;
    } catch {
      return false;
    }
  }

  private async readKeystore(): Promise<LightningKeystore> {
    const content = await fs.readFile(KEYSTORE_FILE, "utf8");
    return JSON.parse(content) as LightningKeystore;
  }

  private async writeKeystore(keystore: LightningKeystore): Promise<void> {
    await this.ensureStorage();
    const tempFile = `${KEYSTORE_FILE}.tmp`;
    await fs.writeFile(tempFile, JSON.stringify(keystore, null, 2), {
      mode: 0o600,
    });
    await fs.rename(tempFile, KEYSTORE_FILE);
  }

  /**
   * Store a mnemonic (shared logic for create/import).
   *
   * Initialize the Spark provider FIRST so connectivity / SDK validation
   * failures don't leave behind an encrypted keystore that blocks future
   * `lightning_create` / `lightning_import` calls (keystoreExists() short-
   * circuits both paths). Only after the provider is up do we persist the
   * keystore and establish the session.
   */
  private async storeWallet(
    name: string,
    mnemonic: string,
    password: string,
    network: Network
  ): Promise<{ walletId: string; provider: SparkLightningProvider }> {
    // 1. Bring up the Spark provider — validates the mnemonic + connectivity.
    //    If this throws, no keystore is written and the user can retry cleanly.
    const provider = await SparkLightningProvider.initialize(mnemonic, network);

    // 2. Persist the keystore now that we know the provider is functional.
    const encrypted = await encrypt(mnemonic, password);
    const walletId = generateWalletId();

    const keystore: LightningKeystore = {
      version: 1,
      walletId,
      name,
      network,
      encrypted,
      createdAt: new Date().toISOString(),
    };
    await this.writeKeystore(keystore);

    // 3. Establish the in-memory session.
    this.session = {
      walletId,
      name,
      network,
      provider,
    };

    return { walletId, provider };
  }

  /**
   * Create a new Lightning wallet with a fresh BIP39 mnemonic.
   */
  async createWallet(
    password: string,
    name: string,
    network?: Network
  ): Promise<LightningCreateResult> {
    if (await this.keystoreExists()) {
      throw new WalletError(
        "A Lightning wallet already exists. Use lightning_unlock to access it, or delete ~/.aibtc/lightning/keystore.json to replace it."
      );
    }

    const mnemonic = generateMnemonic(wordlist, 256);
    const walletNetwork = network || NETWORK;
    const { walletId, provider } = await this.storeWallet(
      name,
      mnemonic,
      password,
      walletNetwork
    );

    const depositAddress = await provider.getDepositAddress();
    const lightningAddress = await this.safeLightningAddress(provider);

    return {
      walletId,
      mnemonic,
      depositAddress,
      lightningAddress,
    };
  }

  /**
   * Derive a Lightning wallet from the main wallet's mnemonic during
   * wallet_create / wallet_import, so users only have to back up one
   * mnemonic.
   *
   * Skips (returns kind:"skipped") when:
   *   - a Lightning keystore already exists — never clobber an existing wallet
   *   - network is not mainnet — Spark currently only supports mainnet, see
   *     toSparkNetwork() in spark-provider.ts
   *
   * Throws on unexpected failures (e.g. Spark connectivity) so callers can
   * surface the error to the user — the main wallet creation has already
   * succeeded by the time we get here, so callers should treat throws as
   * non-fatal warnings rather than propagating them.
   */
  async setupFromMainMnemonic(
    mnemonic: string,
    password: string,
    name: string,
    network: Network
  ): Promise<LightningUnifiedSetupResult> {
    if (network !== "mainnet") {
      return {
        kind: "skipped",
        reason: "network-unsupported",
        message:
          "Lightning is currently only supported on mainnet (Spark has no public Bitcoin testnet).",
      };
    }

    if (await this.keystoreExists()) {
      return {
        kind: "skipped",
        reason: "existing-lightning-wallet",
        message:
          "An existing Lightning wallet was found at ~/.aibtc/lightning/keystore.json — leaving it untouched.",
      };
    }

    const normalized = mnemonic.trim().toLowerCase();
    if (!validateMnemonic(normalized, wordlist)) {
      throw new InvalidMnemonicError();
    }

    const { walletId, provider } = await this.storeWallet(
      name,
      normalized,
      password,
      network
    );

    const depositAddress = await provider.getDepositAddress();
    const lightningAddress = await this.safeLightningAddress(provider);

    return {
      kind: "setup",
      walletId,
      depositAddress,
      lightningAddress,
    };
  }

  /**
   * Import an existing Lightning wallet from a BIP39 mnemonic.
   */
  async importWallet(
    mnemonic: string,
    password: string,
    name: string,
    network?: Network
  ): Promise<LightningImportResult> {
    if (await this.keystoreExists()) {
      throw new WalletError(
        "A Lightning wallet already exists. Use lightning_unlock to access it, or delete ~/.aibtc/lightning/keystore.json to replace it."
      );
    }

    const normalized = mnemonic.trim().toLowerCase();
    if (!validateMnemonic(normalized, wordlist)) {
      throw new InvalidMnemonicError();
    }

    const walletNetwork = network || NETWORK;
    const { walletId, provider } = await this.storeWallet(
      name,
      normalized,
      password,
      walletNetwork
    );

    const depositAddress = await provider.getDepositAddress();
    const lightningAddress = await this.safeLightningAddress(provider);

    return {
      walletId,
      depositAddress,
      lightningAddress,
    };
  }

  /**
   * Unlock the Lightning wallet by decrypting the keystore and initializing
   * a SparkWallet session in-memory.
   */
  /**
   * Unlock the Lightning wallet by decrypting the keystore and initializing
   * a SparkWallet session in-memory. Unlocks run one at a time, so a retry
   * never starts a second Spark wallet next to one still initializing.
   *
   * `mainAddress`: only unlock if this Lightning wallet was derived from the
   * main wallet with that Stacks address (same mnemonic), else throw
   * LightningWalletMismatchError. Used when wallet_unlock unlocks it alongside.
   */
  async unlock(
    password: string,
    options: { mainAddress?: string } = {}
  ): Promise<LightningUnlockResult> {
    const run = this.unlockQueue.then(() => this.unlockNow(password, options));
    this.unlockQueue = run.then(
      () => undefined,
      () => undefined
    );
    try {
      const result = await run;
      this.lastUnlockError = null;
      return result;
    } catch (error) {
      this.lastUnlockError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  private async unlockNow(
    password: string,
    { mainAddress }: { mainAddress?: string }
  ): Promise<LightningUnlockResult> {
    if (!(await this.keystoreExists())) {
      throw new WalletError(
        "No Lightning wallet found. Use lightning_create or lightning_import to set one up."
      );
    }

    const generation = this.lockGeneration;
    const keystore = await this.readKeystore();

    let mnemonic: string;
    try {
      mnemonic = await decrypt(keystore.encrypted, password);
    } catch {
      throw new InvalidPasswordError();
    }
    if (mainAddress && !(await derivesStacksAddress(mnemonic, keystore.network, mainAddress))) {
      throw new LightningWalletMismatchError();
    }

    const provider = await SparkLightningProvider.initialize(
      mnemonic,
      keystore.network
    );

    let balance: { balanceSats: number };
    let lightningAddress: string | null;
    try {
      // Read the balance before opening the session, so a failure here leaves
      // the wallet locked rather than paying while reported as locked.
      balance = await provider.getBalance();
      lightningAddress = await this.safeLightningAddress(provider);
      if (generation !== this.lockGeneration) {
        throw new WalletError(
          "Lightning unlock cancelled: the wallet was locked while Spark was starting."
        );
      }
    } catch (error) {
      closeProvider(provider);
      throw error;
    }

    if (this.session) closeProvider(this.session.provider);
    this.session = {
      walletId: keystore.walletId,
      name: keystore.name,
      network: keystore.network,
      provider,
    };

    return {
      walletId: keystore.walletId,
      balanceSats: balance.balanceSats,
      lightningAddress,
    };
  }

  /**
   * Clear the in-memory session, close its Spark connections, and cancel any
   * unlock still starting Spark.
   */
  lock(): void {
    if (this.session) closeProvider(this.session.provider);
    this.session = null;
    this.lockGeneration++;
  }

  /**
   * After the main wallet's password is rotated, re-encrypt the Lightning
   * keystore under the new password when it was derived from that main wallet
   * (`mainAddress`, same mnemonic) and is encrypted under `oldPassword`, so
   * wallet_unlock keeps unlocking both. Any other keystore is left unchanged.
   * The original keystore is restored if the write cannot be verified.
   */
  async rotatePassword(
    oldPassword: string,
    newPassword: string,
    mainAddress: string
  ): Promise<"rotated" | "different-password" | "other-wallet" | "none"> {
    if (!(await this.keystoreExists())) return "none";
    const keystore = await this.readKeystore();
    let mnemonic: string;
    try {
      mnemonic = await decrypt(keystore.encrypted, oldPassword);
    } catch {
      return "different-password";
    }
    if (!(await derivesStacksAddress(mnemonic, keystore.network, mainAddress))) {
      return "other-wallet";
    }
    const encrypted = await encrypt(mnemonic, newPassword);
    await this.writeKeystore({ ...keystore, encrypted });
    try {
      const verify = await this.readKeystore();
      if ((await decrypt(verify.encrypted, newPassword)) !== mnemonic) {
        throw new Error("decrypted mnemonic does not match");
      }
    } catch (error) {
      await this.writeKeystore(keystore);
      throw new WalletError(
        `Lightning keystore re-encryption failed verification and was restored to the old password: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return "rotated";
  }

  /**
   * Return the active LightningProvider, or null if locked.
   */
  getProvider(): LightningProvider | null {
    return this.session?.provider ?? null;
  }

  /**
   * Does a Lightning keystore exist on disk?
   */
  async hasWallet(): Promise<boolean> {
    return this.keystoreExists();
  }

  /**
   * Is a Lightning wallet currently unlocked?
   */
  isUnlocked(): boolean {
    return this.session !== null;
  }

  /**
   * Lightweight status snapshot for lightning_status.
   */
  async getStatus(): Promise<LightningStatus> {
    if (!this.session) {
      if (!(await this.keystoreExists())) {
        return { locked: true };
      }
      const keystore = await this.readKeystore();
      return {
        locked: true,
        walletId: keystore.walletId,
        name: keystore.name,
        network: keystore.network,
        ...(this.lastUnlockError && { lastUnlockError: this.lastUnlockError }),
      };
    }

    const { walletId, name, network, provider } = this.session;
    const [balance, depositAddress, lightningAddress] = await Promise.all([
      provider.getBalance(),
      provider.getDepositAddress(),
      this.safeLightningAddress(provider),
    ]);

    return {
      locked: false,
      walletId,
      name,
      network,
      balanceSats: balance.balanceSats,
      depositAddress,
      lightningAddress,
    };
  }

  /**
   * Provider.getLightningAddress may be unimplemented — normalize to null.
   */
  private async safeLightningAddress(
    provider: LightningProvider
  ): Promise<string | null> {
    if (!provider.getLightningAddress) return null;
    return provider.getLightningAddress();
  }
}

export function getLightningManager(): LightningManager {
  return LightningManager.getInstance();
}
