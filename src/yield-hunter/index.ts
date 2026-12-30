#!/usr/bin/env node
/**
 * Yield Hunter - Autonomous sBTC yield farming daemon
 *
 * Automatically deposits sBTC to Zest Protocol and compounds earnings.
 * Uses the wallet configured in ~/.aibtc/
 */

import { getWalletManager } from "../services/wallet-manager.js";
import { getZestProtocolService } from "../services/zest.service.js";
import { ZEST_ASSETS } from "../config/contracts.js";
import { NETWORK } from "../config/networks.js";
import { getHiroApi } from "../services/hiro-api.js";
import type { Account } from "../transactions/builder.js";
import { redactSensitive, getSbtcBalance } from "../utils/index.js";
import fs from "fs";
import fsPromises from "fs/promises";
import path from "path";
import os from "os";

// ============================================================================
// Configuration
// ============================================================================

interface YieldHunterConfig {
  /** Minimum sBTC balance (in sats) before depositing to Zest */
  minDepositThreshold: bigint;
  /** Check interval in milliseconds */
  checkIntervalMs: number;
  /** Whether to actually execute transactions (false = dry run) */
  execute: boolean;
  /** Asset to deposit (default: sBTC) */
  asset: string;
}

/**
 * Default configuration for CLI yield hunter daemon.
 *
 * Note: The CLI daemon deposits the full wallet balance when above threshold.
 * To keep some sBTC liquid, use the MCP tools version via yield_hunter_start
 * which has a configurable reserve parameter.
 */
const DEFAULT_CONFIG: YieldHunterConfig = {
  minDepositThreshold: 10_000n, // 0.0001 sBTC (~$10 at $100k BTC)
  checkIntervalMs: 10 * 60 * 1000, // 10 minutes
  execute: false,
  asset: "sBTC",
};

interface YieldHunterState {
  lastCheck: string | null;
  /** A deposit broadcast but not yet confirmed: no new deposit until it settles. */
  pendingDepositTxid?: string;
  totalDeposited: string;
  totalEarned: string;
  transactions: Array<{
    type: "deposit" | "withdraw" | "compound";
    amount: string;
    txid: string;
    timestamp: string;
  }>;
}

const STATE_FILE = path.join(os.homedir(), ".aibtc", "yield-hunter-state.json");

/** Shortest check interval, the same floor as the yield_hunter_start tool. */
const MIN_INTERVAL_SECONDS = 60;
/** Node's setInterval clamps delays above 2^31 - 1 ms (~24.85 days) to 1 ms. */
const MAX_INTERVAL_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

// ============================================================================
// State Management
// ============================================================================

async function loadState(): Promise<YieldHunterState> {
  let content: string;
  try {
    content = await fsPromises.readFile(STATE_FILE, "utf8");
  } catch (error) {
    // No state yet: a first run. Any other read error is reported.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      lastCheck: null,
      totalDeposited: "0",
      totalEarned: "0",
      transactions: [],
    };
  }
  try {
    return JSON.parse(content);
  } catch (error) {
    // Resetting would forget a pending deposit and the history: refuse instead.
    throw new Error(
      `${STATE_FILE} is not valid JSON (${error instanceof Error ? error.message : String(error)}). ` +
        "Fix or move the file before starting the yield hunter."
    );
  }
}

async function saveState(state: YieldHunterState): Promise<void> {
  await fsPromises.writeFile(STATE_FILE, JSON.stringify(state, null, 2));
}

// ============================================================================
// Helpers
// ============================================================================

// Global log file path (set by CLI arg)
let LOG_FILE_PATH: string | null = null;

function formatSats(sats: bigint): string {
  const btc = Number(sats) / 100_000_000;
  return `${btc.toFixed(8)} sBTC (${sats.toString()} sats)`;
}

function log(message: string): void {
  const timestamp = new Date().toISOString();
  const logLine = `[${timestamp}] ${message}`;

  console.log(logLine);

  // Also write to file if --log-file was specified
  if (LOG_FILE_PATH) {
    try {
      fs.appendFileSync(LOG_FILE_PATH, logLine + "\n");
    } catch (error: any) {
      console.error(`Failed to write to log file: ${redactSensitive(error.message)}`);
    }
  }
}

// ============================================================================
// Core Logic
// ============================================================================

async function runCheck(account: Account, config: YieldHunterConfig, state: YieldHunterState): Promise<void> {
  const zest = getZestProtocolService(NETWORK);

  // An earlier deposit still unconfirmed: its sBTC still shows in the wallet,
  // so depositing now would send it again.
  if (state.pendingDepositTxid) {
    const status = await getHiroApi(NETWORK).getTransactionStatus(state.pendingDepositTxid);
    if (status.status === "pending" || status.status === "not_found") {
      log(`Deposit ${state.pendingDepositTxid} is still ${status.status}; waiting for it before depositing again.`);
      state.lastCheck = new Date().toISOString();
      await saveState(state);
      return;
    }
    log(`Deposit ${state.pendingDepositTxid} settled: ${status.status}${status.vm_error ? ` (${status.vm_error})` : ""}`);
    delete state.pendingDepositTxid;
  }

  // Get current sBTC balance in wallet
  const walletBalance = await getSbtcBalance(account.address, NETWORK);
  log(`Wallet sBTC balance: ${formatSats(walletBalance)}`);

  // Get current Zest position
  const position = await zest.getUserPosition(ZEST_ASSETS.sBTC.token, account.address);
  const zestSupplied = BigInt(position.suppliedShares);
  log(`Zest supplied: ${formatSats(zestSupplied)}`);

  // Check if we should deposit
  if (walletBalance >= config.minDepositThreshold) {
    log(`Balance above threshold (${formatSats(config.minDepositThreshold)}), depositing...`);

    if (config.execute) {
      try {
        const result = await zest.supply(account, config.asset, walletBalance);
        log(`Deposited ${formatSats(walletBalance)} to Zest. TxID: ${result.txid}`);

        // Update state
        state.pendingDepositTxid = result.txid;
        state.totalDeposited = (BigInt(state.totalDeposited) + walletBalance).toString();
        state.transactions.push({
          type: "deposit",
          amount: walletBalance.toString(),
          txid: result.txid,
          timestamp: new Date().toISOString(),
        });
      } catch (error: any) {
        log(`Failed to deposit: ${redactSensitive(error.message)}`);
      }
    } else {
      log(`[DRY RUN] Would deposit ${formatSats(walletBalance)} to Zest`);
    }
  } else {
    log(`Balance below threshold, no action needed`);
  }

  // Update state
  state.lastCheck = new Date().toISOString();
  await saveState(state);
}

// ============================================================================
// CLI Commands
// ============================================================================

async function startDaemon(config: YieldHunterConfig): Promise<void> {
  log("Starting Yield Hunter daemon...");
  log(`Network: ${NETWORK}`);
  log(`Min deposit threshold: ${formatSats(config.minDepositThreshold)}`);
  log(`Check interval: ${config.checkIntervalMs / 1000}s`);
  log(`Execute mode: ${config.execute ? "LIVE" : "DRY RUN"}`);

  if (NETWORK !== "mainnet") {
    log("WARNING: Zest Protocol is only available on mainnet");
    process.exit(1);
  }

  // Get wallet
  const walletManager = getWalletManager();
  const wallets = await walletManager.listWallets();

  if (wallets.length === 0) {
    log("No wallets found. Create one with: npx @aibtc/mcp-server");
    log("Then use wallet_create or wallet_import via Claude");
    process.exit(1);
  }

  const activeWalletId = await walletManager.getActiveWalletId();
  if (!activeWalletId) {
    log("No active wallet. Set one with wallet_switch");
    process.exit(1);
  }

  const activeWallet = wallets.find((w) => w.id === activeWalletId);
  log(`Using wallet: ${activeWallet?.name} (${activeWallet?.address})`);

  // Prompt for password
  const password = await promptPassword();

  let account: Account;
  try {
    account = await walletManager.unlock(activeWalletId, password);
    log(`Wallet unlocked: ${account.address}`);
  } catch (error: any) {
    log(`Failed to unlock wallet: ${redactSensitive(error.message)}`);
    process.exit(1);
  }

  // The daemon holds the wallet open for its own lifetime only. The saved
  // auto-lock timeout is left alone: it guards every other session.
  walletManager.disableAutoLockForSession();
  log("Auto-lock disabled for this daemon (the saved auto-lock setting is unchanged)");

  // Load state
  const state = await loadState();

  // Run initial check
  await runCheck(account, config, state);

  // Schedule periodic checks
  log(`\nDaemon running. Press Ctrl+C to stop.\n`);

  const intervalId = setInterval(async () => {
    try {
      await runCheck(account, config, state);
    } catch (error: any) {
      log(`Error during check: ${redactSensitive(error.message)}`);
    }
  }, config.checkIntervalMs);

  // Handle shutdown
  process.on("SIGINT", async () => {
    log("\nShutting down...");
    clearInterval(intervalId);
    await walletManager.lock();
    process.exit(0);
  });

  process.on("SIGTERM", async () => {
    log("\nShutting down...");
    clearInterval(intervalId);
    await walletManager.lock();
    process.exit(0);
  });
}

async function showStatus(): Promise<void> {
  log("Yield Hunter Status");
  log("=".repeat(50));

  const state = await loadState();
  const walletManager = getWalletManager();
  const wallets = await walletManager.listWallets();
  const activeWalletId = await walletManager.getActiveWalletId();
  const activeWallet = wallets.find((w) => w.id === activeWalletId);

  log(`Network: ${NETWORK}`);
  log(`Wallet: ${activeWallet?.name || "None"} (${activeWallet?.address || "N/A"})`);
  log(`Last check: ${state.lastCheck || "Never"}`);
  log(`Total deposited: ${formatSats(BigInt(state.totalDeposited))}`);
  log(`Total earned: ${formatSats(BigInt(state.totalEarned))}`);
  log(`Transaction count: ${state.transactions.length}`);

  if (activeWallet && NETWORK === "mainnet") {
    const zest = getZestProtocolService(NETWORK);
    const position = await zest.getUserPosition(ZEST_ASSETS.sBTC.token, activeWallet.address);
    log(`\nCurrent Zest Position:`);
    log(`  Supplied (shares): ${formatSats(BigInt(position.suppliedShares))}`);
    log(`  Borrowed: ${formatSats(BigInt(position.borrowed))}`);

    const walletBalance = await getSbtcBalance(activeWallet.address, NETWORK);
    log(`\nWallet sBTC: ${formatSats(walletBalance)}`);
  }
}

async function promptPassword(): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write("Enter wallet password: ");

    // Disable echo for password input
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }

    let password = "";

    const onData = (chunk: Buffer) => {
      const char = chunk.toString();

      if (char === "\n" || char === "\r" || char === "\u0003") {
        process.stdin.removeListener("data", onData);
        if (process.stdin.isTTY) {
          process.stdin.setRawMode(false);
        }
        console.log(); // New line after password

        if (char === "\u0003") {
          process.exit(0);
        }

        resolve(password);
      } else if (char === "\u007F" || char === "\b") {
        // Backspace
        password = password.slice(0, -1);
      } else {
        password += char;
      }
    };

    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

// ============================================================================
// Main Entry Point
// ============================================================================

export async function main(args: string[]): Promise<void> {
  const command = args[0] || "help";

  const config: YieldHunterConfig = { ...DEFAULT_CONFIG };

  // Parse flags
  for (const arg of args) {
    if (arg === "--execute" || arg === "-e") {
      config.execute = true;
    } else if (arg.startsWith("--threshold=")) {
      config.minDepositThreshold = BigInt(arg.split("=")[1]);
    } else if (arg.startsWith("--interval=")) {
      const raw = arg.slice("--interval=".length);
      const seconds = Number(raw);
      if (
        raw === "" ||
        !Number.isInteger(seconds) ||
        seconds < MIN_INTERVAL_SECONDS ||
        seconds > MAX_INTERVAL_SECONDS
      ) {
        throw new Error(
          `--interval must be a whole number of seconds between ${MIN_INTERVAL_SECONDS} and ${MAX_INTERVAL_SECONDS}; got "${raw}".`
        );
      }
      config.checkIntervalMs = seconds * 1000;
    } else if (arg.startsWith("--log-file=")) {
      LOG_FILE_PATH = arg.split("=")[1];
    }
  }

  switch (command) {
    case "start":
      await startDaemon(config);
      break;

    case "status":
      await showStatus();
      break;

    case "help":
    default:
      console.log(`
Yield Hunter - Autonomous sBTC yield farming

Usage:
  npx @aibtc/mcp-server yield-hunter <command> [options]

Commands:
  start     Start the yield hunting daemon
  status    Show current status and positions
  help      Show this help message

Options:
  --execute, -e         Actually execute transactions (default: dry run)
  --threshold=<sats>    Minimum sBTC (in sats) before depositing (default: 10000)
  --interval=<seconds>  Check interval in seconds (default: 600)
  --log-file=<path>     Log to file in addition to stdout

Examples:
  npx @aibtc/mcp-server yield-hunter start
  npx @aibtc/mcp-server yield-hunter start --execute
  npx @aibtc/mcp-server yield-hunter start --execute --threshold=100000
  npx @aibtc/mcp-server yield-hunter start --log-file=/tmp/yield-hunter.log
  npx @aibtc/mcp-server yield-hunter status

Note: Requires a wallet created via the MCP server. Run:
  npx @aibtc/mcp-server --install

Then use Claude to create a wallet with wallet_create or wallet_import.
`);
      break;
  }
}
