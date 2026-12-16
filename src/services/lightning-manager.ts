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
import { LightningProviderClosedError, type LightningProvider } from "./lightning/provider.js";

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
  /** Stacks address of the main wallet that unlocked this alongside itself (wallet_unlock), null for lightning_unlock. */
  mainAddress: string | null;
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
  constructor(message = "The Lightning wallet was not derived from this wallet's mnemonic.") {
    super(message);
    this.name = "LightningWalletMismatchError";
  }
}

/** An unlock cancelled by a lock (or abandoned in the queue). Not a failure to report. */
export class LightningUnlockCancelledError extends WalletError {
  constructor(message = "Lightning unlock cancelled: the wallet was locked while Spark was starting.") {
    super(message);
    this.name = "LightningUnlockCancelledError";
  }
}

/** An alongside unlock found a lightning_unlock session already open (left as is). */
export class LightningAlreadyOpenError extends WalletError {
  constructor() {
    super("A Lightning wallet opened separately (lightning_unlock, lightning_create or lightning_import) is already open.");
    this.name = "LightningAlreadyOpenError";
  }
}

/**
 * Does `mnemonic` derive the Stacks address `address` (account 0)? Derived
 * for the address's own network (SP/SM mainnet, ST/SN testnet), so a testnet
 * main wallet still matches its mainnet Lightning wallet.
 */
async function derivesStacksAddress(mnemonic: string, address: string): Promise<boolean> {
  const network: Network = /^S[PM]/.test(address) ? "mainnet" : "testnet";
  const wallet = await generateWallet({ secretKey: mnemonic, password: "" });
  return getStxAddress(wallet.accounts[0], network) === address;
}

/** Whole-unlock budget for the Spark steps, kept well under MCP client tool timeouts. */
const SPARK_UNLOCK_BUDGET_MS = 30_000;
/**
 * Budget for an explicit lightning_unlock. A real unlock takes 8-10 s; this
 * stays under the ~60 s an MCP client waits for a tool, so a stalled Spark
 * gets a clear timeout rather than a client cancel.
 */
const STANDALONE_UNLOCK_BUDGET_MS = 55_000;

/** Reject when a Spark step is still running at `deadline`. */
async function withDeadline<T>(promise: Promise<T>, deadline: number, step: string | (() => string)): Promise<T> {
  if (!Number.isFinite(deadline)) return promise;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new WalletError(`Lightning unlock timed out ${typeof step === "function" ? step() : step}. Retry with lightning_unlock.`)),
      Math.max(0, deadline - Date.now())
    );
    // The deadline only ends the wait early; it must not hold the event loop
    // open when nothing else is pending.
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
  /** Bumped by lock() and lockAlongsideMain(); cancels unlocks wallet_unlock started. */
  private mainLockGeneration = 0;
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
    network: Network,
    /** Set when derived from a main wallet (setupFromMainMnemonic): that wallet's locks lock it. */
    mainAddress: string | null = null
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

    // 3. Establish the in-memory session. Close any previous one, and cancel
    // queued unlocks: they read the keystore this call just replaced.
    if (this.session) closeProvider(this.session.provider);
    this.lockGeneration++;
    this.mainLockGeneration++;
    this.session = {
      walletId,
      name,
      network,
      provider,
      mainAddress,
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

    const mainWallet = await generateWallet({ secretKey: normalized, password: "" });
    const { walletId, provider } = await this.storeWallet(
      name,
      normalized,
      password,
      network,
      getStxAddress(mainWallet.accounts[0], network)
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
   * a SparkWallet session in-memory. Unlocks run one at a time, so a retry
   * never starts a second Spark wallet next to one still initializing, and
   * the Spark steps share SPARK_UNLOCK_BUDGET_MS so a stalled network
   * fails the unlock instead of blocking later ones.
   *
   * `mainAddress`: only unlock if this Lightning wallet was derived from the
   * main wallet with that Stacks address (same mnemonic), else throw
   * LightningWalletMismatchError. Used when wallet_unlock unlocks it alongside.
   */
  async unlock(
    password: string,
    options: {
      mainAddress?: string;
      /** Checked just before the session opens (e.g. the main wallet is still unlocked). */
      stillWanted?: () => boolean;
    } = {}
  ): Promise<LightningUnlockResult> {
    // Read the lock generation now: a lock() while this waits in the queue
    // must cancel it too. Unlocks for the main wallet watch the main-lock
    // generation; lightning_unlock only an explicit lightning lock.
    const generation = () => (options.mainAddress ? this.mainLockGeneration : this.lockGeneration);
    const startGeneration = generation();
    const isCurrent = () => generation() === startGeneration && (options.stillWanted?.() ?? true);
    // wallet_unlock's alongside unlock must answer within MCP client timeouts;
    // lightning_unlock gets longer, but still bounded so a hung Spark start
    // can't block every later unlock. The budget starts now, so time queued counts.
    const deadline = Date.now() + (options.mainAddress ? SPARK_UNLOCK_BUDGET_MS : STANDALONE_UNLOCK_BUDGET_MS);
    let started = false;
    const queued = this.unlockQueue.then(() => {
      started = true;
      return this.unlockNow(password, options, isCurrent, deadline);
    });
    // The inner steps share this deadline and reject first with their own
    // step name; this outer timer only fires while still queued.
    const run = withDeadline(queued, deadline + 50, () =>
      started ? "decrypting the Lightning keystore" : "waiting for another Lightning unlock"
    );
    this.unlockQueue = queued.then(
      () => undefined,
      () => undefined
    );
    try {
      const result = await run;
      this.lastUnlockError = null;
      return result;
    } catch (error) {
      // A wallet_unlock finding another password or another wallet's keystore
      // is expected, not a failure worth reporting in lightning_status.
      const expected =
        error instanceof LightningUnlockCancelledError ||
        (options.mainAddress !== undefined &&
          (error instanceof InvalidPasswordError ||
            error instanceof LightningWalletMismatchError ||
            error instanceof LightningAlreadyOpenError));
      // An expected outcome replaces, rather than leaves standing, an older error.
      this.lastUnlockError = expected ? null : error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  private async unlockNow(
    password: string,
    { mainAddress }: { mainAddress?: string },
    isCurrent: () => boolean,
    deadline: number
  ): Promise<LightningUnlockResult> {
    // Its caller already gave up (timed out or cancelled while queued): don't
    // decrypt or start Spark for nobody.
    if (Date.now() >= deadline || !isCurrent()) {
      throw new LightningUnlockCancelledError("Lightning unlock cancelled before it started (timed out or locked while queued).");
    }
    // An alongside unlock must not replace a session lightning_unlock opened
    // while this one waited in the queue.
    if (mainAddress && this.session && this.session.mainAddress === null) {
      throw new LightningAlreadyOpenError();
    }
    // Another wallet_unlock for this wallet opened it while this one waited.
    if (mainAddress && this.session?.mainAddress === mainAddress) {
      const open = this.session;
      let balance: { balanceSats: number };
      let lightningAddress: string | null;
      try {
        balance = await withDeadline(open.provider.getBalance(), deadline, "reading the Lightning balance");
        lightningAddress = await withDeadline(this.safeLightningAddress(open.provider), deadline, "reading the Lightning address");
      } catch (error) {
        // A lock closed the provider during the reads: that is a cancel.
        if (error instanceof LightningProviderClosedError) throw new LightningUnlockCancelledError();
        throw error;
      }
      // A lock may have closed it during the reads.
      if (!isCurrent() || this.session !== open) throw new LightningUnlockCancelledError();
      return { walletId: open.walletId, balanceSats: balance.balanceSats, lightningAddress };
    }
    if (!(await this.keystoreExists())) {
      throw new WalletError(
        "No Lightning wallet found. Use lightning_create or lightning_import to set one up."
      );
    }

    const keystore = await this.readKeystore();

    let mnemonic: string;
    try {
      mnemonic = await decrypt(keystore.encrypted, password);
    } catch {
      throw new InvalidPasswordError();
    }
    if (mainAddress && !(await derivesStacksAddress(mnemonic, mainAddress))) {
      throw new LightningWalletMismatchError();
    }

    // Decrypt and derivation are slow: don't start Spark if the caller gave up meanwhile.
    if (Date.now() >= deadline || !isCurrent()) throw new LightningUnlockCancelledError();
    const initializing = SparkLightningProvider.initialize(mnemonic, keystore.network);
    let provider: SparkLightningProvider;
    try {
      provider = await withDeadline(initializing, deadline, "starting the Spark wallet");
    } catch (error) {
      // If it starts after the timeout, close it rather than leak it.
      initializing.then(closeProvider, () => undefined);
      throw error;
    }

    let balance: { balanceSats: number };
    let lightningAddress: string | null;
    try {
      // Read the balance before opening the session, so a failure here leaves
      // the wallet locked rather than paying while reported as locked.
      balance = await withDeadline(provider.getBalance(), deadline, "reading the Lightning balance");
      lightningAddress = await withDeadline(this.safeLightningAddress(provider), deadline, "reading the Lightning address");
      if (!isCurrent()) throw new LightningUnlockCancelledError();
    } catch (error) {
      closeProvider(provider);
      throw error;
    }

    // Recheck ownership now: a lightning_unlock session opened while this one
    // ran is never replaced by wallet_unlock's alongside unlock.
    if (mainAddress && this.session && this.session.mainAddress === null) {
      closeProvider(provider);
      throw new LightningAlreadyOpenError();
    }
    if (this.session) closeProvider(this.session.provider);
    this.session = {
      walletId: keystore.walletId,
      name: keystore.name,
      network: keystore.network,
      provider,
      mainAddress: mainAddress ?? null,
    };

    return {
      walletId: keystore.walletId,
      balanceSats: balance.balanceSats,
      lightningAddress,
    };
  }

  /**
   * Clear the in-memory session and cancel any unlock still starting Spark.
   * The provider closes its connections once any payment still routing
   * through it has settled.
   */
  lock(): void {
    if (this.session) closeProvider(this.session.provider);
    this.session = null;
    this.lastUnlockError = null;
    // Unlocks still queued are cancelled (generation below); let new ones start
    // without waiting behind a Spark start that may be hung.
    this.unlockQueue = Promise.resolve();
    this.lockGeneration++;
    this.mainLockGeneration++;
  }

  /**
   * Called on every main-wallet lock: lock the Lightning session only if the
   * main wallet unlocked it (wallet_unlock), and cancel unlocks in flight. A
   * Lightning wallet unlocked on its own with lightning_unlock stays open.
   *
   * Pass `mainAddress` to lock only that wallet's session: a session
   * `setupFromMainMnemonic` opened for another main wallet stays open, so
   * locking wallet A cannot cut the Lightning wallet wallet B is paying with.
   * Without it, any alongside session is locked (wallet_unlock does this when
   * it finds one opened for a different wallet).
   * Returns whether a session was locked.
   */
  lockAlongsideMain(mainAddress?: string): boolean {
    // Cancel unlocks wallet_unlock started; a lightning_unlock in flight is not the main wallet's.
    this.mainLockGeneration++;
    // The queue is kept: a lightning_unlock may still be running in it, and a
    // new wallet_unlock must not run beside it.
    if (!this.session || this.session.mainAddress === null) return false;
    if (mainAddress !== undefined && this.session.mainAddress !== mainAddress) {
      return false;
    }
    closeProvider(this.session.provider);
    this.session = null;
    this.lastUnlockError = null;
    return true;
  }

  /** Stacks address of the main wallet that unlocked this session, or null. */
  unlockedByMain(): string | null {
    return this.session?.mainAddress ?? null;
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
    if (!(await derivesStacksAddress(mnemonic, mainAddress))) {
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
