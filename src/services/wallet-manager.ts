import { generateWallet, getStxAddress } from "@stacks/wallet-sdk";
import { MAX_AUTO_LOCK_MINUTES } from "../config/auto-lock.js";
import { validateMnemonic, generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  encrypt,
  decrypt,
  generateWalletId,
  initializeStorage,
  readWalletIndex,
  readKeystore,
  writeKeystore,
  readAppConfig,
  writeAppConfig,
  addWalletToIndex,
  removeWalletFromIndex,
  deleteWalletStorage,
  updateWalletMetadata,
  backupKeystore,
  restoreKeystoreBackup,
  deleteKeystoreBackup,
  type WalletMetadata,
  type KeystoreFile,
  type WalletAddresses,
} from "../utils/index.js";
import {
  WalletError,
  WalletNotFoundError,
  InvalidPasswordError,
  InvalidMnemonicError,
} from "../utils/errors.js";
import { NETWORK, type Network } from "../config/networks.js";
import type { Account } from "../transactions/builder.js";
import { resetPendingNonce } from "../transactions/builder.js";
import { getSpendLimiter } from "./spend-limiter.js";
import { getLightningManager } from "./lightning-manager.js";
import { deriveBitcoinAddress, deriveBitcoinKeyPair, deriveTaprootAddress, deriveTaprootKeyPair, deriveNostrKeyPair } from "../utils/bitcoin.js";

/**
 * Session state for unlocked wallet
 */
interface Session {
  walletId: string;
  account: Account;
  unlockedAt: Date;
  expiresAt: Date | null;
}

/** Zero out sensitive key buffers before dropping references. */
function zeroAccountKeys(account: Account): void {
  if (account.btcPrivateKey) account.btcPrivateKey.fill(0);
  if (account.btcPublicKey) account.btcPublicKey.fill(0);
  if (account.taprootPrivateKey) account.taprootPrivateKey.fill(0);
  if (account.taprootPublicKey) account.taprootPublicKey.fill(0);
  if (account.nostrPrivateKey) account.nostrPrivateKey.fill(0);
  if (account.nostrPublicKey) account.nostrPublicKey.fill(0);
}

/**
 * Base result for wallet operations that return addresses
 */
interface WalletResult extends WalletAddresses {
  walletId: string;
}

/**
 * Result from creating a new wallet (includes mnemonic shown once)
 */
export interface WalletCreateResult extends WalletResult {
  mnemonic: string;
}

/**
 * Result from importing a wallet
 */
export type WalletImportResult = WalletResult;

/**
 * Wallet manager singleton - handles wallet creation, encryption, and session management
 */
class WalletManager {
  private static instance: WalletManager;
  private session: Session | null = null;
  private lockTimer: NodeJS.Timeout | null = null;
  private initialized = false;

  private constructor() {}

  /**
   * Get singleton instance
   */
  static getInstance(): WalletManager {
    if (!WalletManager.instance) {
      WalletManager.instance = new WalletManager();
    }
    return WalletManager.instance;
  }

  /**
   * Ensure storage is initialized
   */
  private async ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      await initializeStorage();
      this.initialized = true;
    }
  }

  /**
   * Store a wallet from mnemonic (shared logic for create/import)
   */
  private async storeWallet(
    name: string,
    mnemonic: string,
    password: string,
    walletNetwork: Network
  ): Promise<WalletResult> {
    const wallet = await generateWallet({
      secretKey: mnemonic,
      password: "",
    });

    const stacksAccount = wallet.accounts[0];
    const stacksAddress = getStxAddress(stacksAccount, walletNetwork);
    const { address: bitcoinAddress } = deriveBitcoinAddress(mnemonic, walletNetwork);
    const { address: taprootAddress } = deriveTaprootAddress(mnemonic, walletNetwork);

    const encrypted = await encrypt(mnemonic, password);
    const walletId = generateWalletId();

    const keystore: KeystoreFile = {
      version: 1,
      encrypted,
      addressIndex: 0,
    };
    await writeKeystore(walletId, keystore);

    const metadata: WalletMetadata = {
      id: walletId,
      name,
      address: stacksAddress,
      btcAddress: bitcoinAddress,
      taprootAddress,
      network: walletNetwork,
      createdAt: new Date().toISOString(),
    };
    await addWalletToIndex(metadata);

    const config = await readAppConfig();
    config.activeWalletId = walletId;
    await writeAppConfig(config);

    return {
      walletId,
      address: stacksAddress,
      btcAddress: bitcoinAddress,
      taprootAddress,
    };
  }

  /**
   * Create a new wallet with BIP39 mnemonic
   */
  async createWallet(
    name: string,
    password: string,
    network?: Network
  ): Promise<WalletCreateResult> {
    await this.ensureInitialized();

    const mnemonic = generateMnemonic(wordlist, 256);
    const result = await this.storeWallet(name, mnemonic, password, network || NETWORK);

    return { ...result, mnemonic };
  }

  /**
   * Import an existing wallet from mnemonic
   */
  async importWallet(
    name: string,
    mnemonic: string,
    password: string,
    network?: Network
  ): Promise<WalletImportResult> {
    await this.ensureInitialized();

    const normalizedMnemonic = mnemonic.trim().toLowerCase();
    if (!validateMnemonic(normalizedMnemonic, wordlist)) {
      throw new InvalidMnemonicError();
    }

    return this.storeWallet(name, normalizedMnemonic, password, network || NETWORK);
  }

  /**
   * Unlock a wallet for use
   */
  async unlock(
    walletId: string,
    password: string,
    { resetSpendSession = true }: { resetSpendSession?: boolean } = {}
  ): Promise<Account> {
    await this.ensureInitialized();

    // Get wallet metadata
    const index = await readWalletIndex();
    const walletMeta = index.wallets.find((w) => w.id === walletId);
    if (!walletMeta) {
      throw new WalletNotFoundError(walletId);
    }

    // Read keystore
    let keystore: KeystoreFile;
    try {
      keystore = await readKeystore(walletId);
    } catch {
      throw new WalletNotFoundError(walletId);
    }

    // Decrypt mnemonic
    let mnemonic: string;
    try {
      mnemonic = await decrypt(keystore.encrypted, password);
    } catch {
      throw new InvalidPasswordError();
    }

    // Generate account from mnemonic
    const wallet = await generateWallet({
      secretKey: mnemonic,
      password: "",
    });

    const stacksAccount = wallet.accounts[0];
    const address = getStxAddress(stacksAccount, walletMeta.network);

    // Derive Bitcoin key pair (includes private key for signing)
    const {
      address: btcAddress,
      privateKey: btcPrivateKey,
      publicKeyBytes: btcPublicKey,
    } = deriveBitcoinKeyPair(mnemonic, walletMeta.network);

    // Derive Taproot key pair (includes private key for sBTC deposits)
    const {
      address: taprootAddress,
      privateKey: taprootPrivateKey,
      internalPubKeyBytes: taprootPublicKey,
    } = deriveTaprootKeyPair(mnemonic, walletMeta.network);

    // Derive Nostr key pair via NIP-06 path m/44'/1237'/0'/0/0
    const {
      privateKey: nostrPrivateKey,
      publicKey: nostrPublicKey,
    } = deriveNostrKeyPair(mnemonic, walletMeta.network);

    const account: Account = {
      address,
      btcAddress,
      taprootAddress,
      privateKey: stacksAccount.stxPrivateKey,
      btcPrivateKey,
      btcPublicKey,
      taprootPrivateKey,
      taprootPublicKey,
      nostrPrivateKey,
      nostrPublicKey,
      sponsorApiKey: walletMeta.sponsorApiKey,
      network: walletMeta.network,
    };

    // Update last used timestamp
    await updateWalletMetadata(walletId, {
      lastUsed: new Date().toISOString(),
    });

    // Get auto-lock timeout
    const config = await readAppConfig();

    // Unlocking another wallet replaces the session without lock(), so do what
    // lock() does for the old one here, before any await below can fail: the
    // later lock paths are scoped to the new wallet and would never close the
    // old wallet's Lightning session.
    const previous = this.session?.account;
    if (previous && previous.address !== address) {
      try {
        getLightningManager().lockAlongsideMain(previous.address);
      } finally {
        zeroAccountKeys(previous);
        this.session = null;
      }
    }

    // Create session
    const now = new Date();
    this.session = {
      walletId,
      account,
      unlockedAt: now,
      expiresAt:
        config.autoLockTimeout > 0
          ? new Date(now.getTime() + config.autoLockTimeout * 60 * 1000)
          : null,
    };

    // Start auto-lock timer
    this.startAutoLockTimer(config.autoLockTimeout);

    // Update active wallet
    config.activeWalletId = walletId;
    await writeAppConfig(config);

    // Reset pending nonce counter so the new session re-syncs with the chain
    await resetPendingNonce(account.address);

    // An unlock the user supplied the password for starts a fresh per-session
    // spend budget. An unlock from the server's configured password does not:
    // the agent can do that alone, so it must not be able to refill its budget.
    if (resetSpendSession) getSpendLimiter().resetSession(account.address);

    return account;
  }

  /**
   * Lock the wallet (clear session)
   */
  async lock(): Promise<void> {
    this.clearAutoLockTimer();
    // Everything up to the nonce reset is synchronous, so an unlock that
    // lands meanwhile can't be wiped by this lock, and nothing here can fail
    // before the session is gone.
    const account = this.session?.account;
    try {
      // wallet_unlock unlocks Lightning alongside, so every lock path
      // (wallet_lock, the idle timer, wallet_switch) locks that too:
      // otherwise L402 keeps paying.
      getLightningManager().lockAlongsideMain(account?.address);
    } finally {
      if (account) zeroAccountKeys(account);
      this.session = null;
    }
    // Reset the pending nonce counter. The session spend budget is kept:
    // unlock() decides whether to reset it.
    if (account) await resetPendingNonce(account.address);
  }

  /**
   * Get the active account if unlocked
   */
  getActiveAccount(): Account | null {
    if (!this.session) {
      return null;
    }

    // Check if session expired
    if (this.session.expiresAt && new Date() > this.session.expiresAt) {
      void this.lock();
      return null;
    }

    return this.session.account;
  }

  /**
   * Check if a wallet is unlocked
   */
  isUnlocked(): boolean {
    return this.getActiveAccount() !== null;
  }

  /**
   * Get session info (without sensitive data)
   */
  getSessionInfo(): (WalletAddresses & {
    walletId: string;
    expiresAt: Date | null;
  }) | null {
    if (!this.session) {
      return null;
    }

    // Check expiry
    if (this.session.expiresAt && new Date() > this.session.expiresAt) {
      void this.lock();
      return null;
    }

    return {
      walletId: this.session.walletId,
      address: this.session.account.address,
      btcAddress: this.session.account.btcAddress,
      taprootAddress: this.session.account.taprootAddress,
      expiresAt: this.session.expiresAt,
    };
  }

  /**
   * Get the full account (with private keys for signing)
   * WARNING: Returns sensitive data. Only use for transaction signing.
   */
  getAccount(): Account | null {
    if (!this.session) {
      return null;
    }

    // Check expiry
    if (this.session.expiresAt && new Date() > this.session.expiresAt) {
      void this.lock();
      return null;
    }

    return this.session.account;
  }

  /**
   * List all wallets (metadata only)
   */
  async listWallets(): Promise<WalletMetadata[]> {
    await this.ensureInitialized();
    const index = await readWalletIndex();
    return index.wallets;
  }

  /**
   * Check if any wallets exist
   */
  async hasWallets(): Promise<boolean> {
    await this.ensureInitialized();
    const index = await readWalletIndex();
    return index.wallets.length > 0;
  }

  /**
   * Get active wallet ID from config
   */
  async getActiveWalletId(): Promise<string | null> {
    await this.ensureInitialized();
    const config = await readAppConfig();
    return config.activeWalletId;
  }

  /**
   * Switch active wallet (note: requires unlock after switching)
   */
  async switchWallet(walletId: string): Promise<void> {
    await this.ensureInitialized();

    // Verify wallet exists
    const index = await readWalletIndex();
    const walletMeta = index.wallets.find((w) => w.id === walletId);
    if (!walletMeta) {
      throw new WalletNotFoundError(walletId);
    }

    // Lock current session
    await this.lock();

    // Update active wallet
    const config = await readAppConfig();
    config.activeWalletId = walletId;
    await writeAppConfig(config);
  }

  /**
   * Delete a wallet (requires password confirmation)
   */
  async deleteWallet(walletId: string, password: string): Promise<void> {
    await this.ensureInitialized();

    // Verify wallet exists
    const index = await readWalletIndex();
    const walletMeta = index.wallets.find((w) => w.id === walletId);
    if (!walletMeta) {
      throw new WalletNotFoundError(walletId);
    }

    // Verify password by attempting to decrypt
    let keystore: KeystoreFile;
    try {
      keystore = await readKeystore(walletId);
    } catch {
      throw new WalletNotFoundError(walletId);
    }

    try {
      await decrypt(keystore.encrypted, password);
    } catch {
      throw new InvalidPasswordError();
    }

    // If this wallet is currently active, lock it
    if (this.session?.walletId === walletId) {
      await this.lock();
    }

    // Delete wallet storage
    await deleteWalletStorage(walletId);

    // Remove from index
    await removeWalletFromIndex(walletId);

    // Update active wallet if needed
    const config = await readAppConfig();
    if (config.activeWalletId === walletId) {
      const remainingWallets = (await readWalletIndex()).wallets;
      config.activeWalletId =
        remainingWallets.length > 0 ? remainingWallets[0].id : null;
      await writeAppConfig(config);
    }
  }

  /**
   * Export mnemonic (requires password verification)
   */
  async exportMnemonic(walletId: string, password: string): Promise<string> {
    await this.ensureInitialized();

    // Verify wallet exists
    const index = await readWalletIndex();
    const walletMeta = index.wallets.find((w) => w.id === walletId);
    if (!walletMeta) {
      throw new WalletNotFoundError(walletId);
    }

    // Read keystore
    let keystore: KeystoreFile;
    try {
      keystore = await readKeystore(walletId);
    } catch {
      throw new WalletNotFoundError(walletId);
    }

    // Decrypt and return mnemonic
    try {
      return await decrypt(keystore.encrypted, password);
    } catch {
      throw new InvalidPasswordError();
    }
  }

  /**
   * Rotate wallet password (atomic: backup → re-encrypt → verify → cleanup)
   */
  async rotatePassword(
    walletId: string,
    oldPassword: string,
    newPassword: string
  ): Promise<void> {
    await this.ensureInitialized();

    // Validate new password
    if (newPassword.length < 8) {
      throw new WalletError("New password must be at least 8 characters");
    }
    if (oldPassword === newPassword) {
      throw new WalletError("New password must be different from old password");
    }

    // Verify wallet exists in index
    const index = await readWalletIndex();
    const walletMeta = index.wallets.find((w) => w.id === walletId);
    if (!walletMeta) {
      throw new WalletNotFoundError(walletId);
    }

    // Read keystore
    let keystore: KeystoreFile;
    try {
      keystore = await readKeystore(walletId);
    } catch {
      throw new WalletNotFoundError(walletId);
    }

    // Decrypt mnemonic with old password
    let mnemonic: string;
    try {
      mnemonic = await decrypt(keystore.encrypted, oldPassword);
    } catch {
      throw new InvalidPasswordError();
    }

    // Verify derived address matches wallet metadata (integrity check)
    const wallet = await generateWallet({
      secretKey: mnemonic,
      password: "",
    });
    const derivedAddress = getStxAddress(wallet.accounts[0], walletMeta.network);
    if (derivedAddress !== walletMeta.address) {
      throw new WalletError(
        "Keystore integrity check failed: derived address does not match wallet metadata"
      );
    }

    // Backup keystore before modifying
    await backupKeystore(walletId);

    try {
      // Re-encrypt mnemonic with new password
      const newEncrypted = await encrypt(mnemonic, newPassword);
      const newKeystore: KeystoreFile = {
        ...keystore,
        encrypted: newEncrypted,
      };
      await writeKeystore(walletId, newKeystore);

      // Verify round-trip: read back, decrypt with new password, check address
      const verifyKeystore = await readKeystore(walletId);
      const verifyMnemonic = await decrypt(verifyKeystore.encrypted, newPassword);
      const verifyWallet = await generateWallet({
        secretKey: verifyMnemonic,
        password: "",
      });
      const verifyAddress = getStxAddress(
        verifyWallet.accounts[0],
        walletMeta.network
      );
      if (verifyAddress !== walletMeta.address) {
        throw new Error("Round-trip verification failed: address mismatch");
      }

      // Verify old password is rejected
      let oldPasswordStillWorks = false;
      try {
        await decrypt(verifyKeystore.encrypted, oldPassword);
        oldPasswordStillWorks = true;
      } catch {
        // Expected: old password should fail
      }
      if (oldPasswordStillWorks) {
        throw new Error(
          "Verification failed: old password still decrypts the keystore"
        );
      }
    } catch (error) {
      // Restore from backup on any failure, preserving original error
      try {
        await restoreKeystoreBackup(walletId);
      } catch (restoreError) {
        const originalMsg = error instanceof Error ? error.message : String(error);
        const rollbackMsg = restoreError instanceof Error ? restoreError.message : String(restoreError);
        throw new WalletError(
          `Password rotation failed and keystore backup restore also failed: ${originalMsg}; rollback error: ${rollbackMsg}`
        );
      }
      throw error;
    }

    // All verifications passed — best-effort cleanup of backup
    try {
      await deleteKeystoreBackup(walletId);
    } catch {
      // Don't fail rotation if backup cleanup fails
    }

    // Lock wallet if currently unlocked (force re-auth with new password)
    if (this.session?.walletId === walletId) {
      await this.lock();
    }
  }

  /**
   * Set auto-lock timeout
   */
  async setAutoLockTimeout(minutes: number): Promise<void> {
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_AUTO_LOCK_MINUTES) {
      throw new Error(
        `Auto-lock timeout must be a whole number of minutes from 0 to ${MAX_AUTO_LOCK_MINUTES} ` +
          `(a timer cannot wait longer; a larger delay fires at once). Got ${minutes}.`
      );
    }
    await this.ensureInitialized();
    const config = await readAppConfig();
    config.autoLockTimeout = minutes;
    await writeAppConfig(config);

    // Update current session expiry if unlocked
    if (this.session) {
      this.session.expiresAt =
        minutes > 0
          ? new Date(Date.now() + minutes * 60 * 1000)
          : null;
      this.startAutoLockTimer(minutes);
    }
  }

  /**
   * Keep the current session unlocked until this process exits or locks it.
   * Unlike setAutoLockTimeout(0) this is not persisted, so other processes
   * and later sessions keep the configured auto-lock.
   */
  disableAutoLockForSession(): void {
    if (!this.session) throw new Error("Wallet is not unlocked");
    this.session.expiresAt = null;
    this.clearAutoLockTimer();
  }

  /**
   * Start auto-lock timer
   */
  private startAutoLockTimer(minutes: number): void {
    this.clearAutoLockTimer();

    if (minutes <= 0) {
      return; // No auto-lock
    }

    this.lockTimer = setTimeout(() => {
      void this.lock();
    }, minutes * 60 * 1000);
  }

  /**
   * Clear auto-lock timer
   */
  private clearAutoLockTimer(): void {
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
  }
}

// Export singleton getter
export function getWalletManager(): WalletManager {
  return WalletManager.getInstance();
}

/**
 * Return the active unlocked wallet account or throw a clear error.
 */
export function requireUnlockedWallet(
  message = "Wallet is not unlocked. Use wallet_unlock first to enable signing."
): Account {
  const account = getWalletManager().getActiveAccount();
  if (!account) {
    throw new Error(message);
  }
  return account;
}
