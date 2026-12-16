import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cvToJSON, hexToCV } from "@stacks/transactions";
import { getAccount, getWalletAddress, NETWORK } from "../services/x402.service.js";
import { getZestProtocolService } from "../services/zest.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { ZEST_ASSETS } from "../config/contracts.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse, getSbtcBalance } from "../utils/index.js";

// ============================================================================
// Constants
// ============================================================================

/**
 * Default reserve amount to keep liquid in wallet (in satoshis).
 *
 * This reserve is sBTC that won't be deposited to Zest, keeping it available
 * for other purposes (transfers, x402 API payments, etc.).
 *
 * Note: Stacks transaction fees are paid in STX, not sBTC. This reserve does
 * NOT help pay for Zest deposit transaction fees.
 *
 * Default: 0 sats (deposit all sBTC to maximize yield)
 *
 * Customize via yield_hunter_start or yield_hunter_configure reserve parameter.
 */
const DEFAULT_RESERVE_SATS = 0n;

/** Maximum retries for failed transactions */
const MAX_RETRIES = 3;

/** Delay between retries (ms) */
const RETRY_DELAY_MS = 5_000;

/** Shortest allowed check interval (seconds). */
const MIN_INTERVAL_SECONDS = 60;

/** A whole, non-negative number of sats, as a decimal string. */
const satsInput = z
  .string()
  .refine((v) => v.length > 0 && [...v].every((c) => c >= "0" && c <= "9"), {
    message: "must be a whole number of sats (digits only)",
  })
  .optional();

const intervalInput = z.number().int().min(MIN_INTERVAL_SECONDS).optional();

// ============================================================================
// Yield Hunter State
// ============================================================================

interface YieldHunterState {
  running: boolean;
  intervalId: NodeJS.Timeout | null;
  config: {
    minDepositThreshold: bigint;
    reserve: bigint;
    checkIntervalMs: number;
    asset: string;
  };
  stats: {
    lastCheck: Date | null;
    totalDeposited: bigint;
    checksRun: number;
    depositsExecuted: number;
    lastError: string | null;
    currentApy: number | null;
    lastApyFetch: Date | null;
  };
  pendingTx: {
    txid: string;
    type: "deposit" | "withdraw";
    amount: bigint;
    startedAt: Date;
  } | null;
  logs: Array<{
    timestamp: string;
    type: "info" | "action" | "error" | "warning";
    message: string;
  }>;
}

const state: YieldHunterState = {
  running: false,
  intervalId: null,
  config: {
    minDepositThreshold: 10_000n, // 0.0001 sBTC
    reserve: DEFAULT_RESERVE_SATS,
    checkIntervalMs: 10 * 60 * 1000, // 10 minutes
    asset: "sBTC",
  },
  stats: {
    lastCheck: null,
    totalDeposited: 0n,
    checksRun: 0,
    depositsExecuted: 0,
    lastError: null,
    currentApy: null,
    lastApyFetch: null,
  },
  pendingTx: null,
  logs: [],
};

const MAX_LOGS = 100;

function addLog(type: "info" | "action" | "error" | "warning", message: string) {
  state.logs.unshift({
    timestamp: new Date().toISOString(),
    type,
    message,
  });
  // Keep only last N logs
  if (state.logs.length > MAX_LOGS) {
    state.logs = state.logs.slice(0, MAX_LOGS);
  }
  // Also log to stderr for debugging
  console.error(`[YieldHunter] [${type.toUpperCase()}] ${message}`);
}

function formatSats(sats: bigint): string {
  const btc = Number(sats) / 100_000_000;
  return `${btc.toFixed(8)} sBTC`;
}

function formatApy(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

// ============================================================================
// Core Yield Hunting Logic
// ============================================================================

/** Read a uint from a Zest vault read-only function that returns (ok uint). */
async function readVaultUint(fn: string): Promise<bigint> {
  const vaultContract = ZEST_ASSETS.sBTC.vault;
  const result = await getHiroApi(NETWORK).callReadOnlyFunction(
    vaultContract,
    fn,
    [],
    vaultContract.split(".")[0]
  );
  if (!result.okay || !result.result) {
    throw new Error(`${vaultContract}.${fn} failed: ${result.cause ?? "no result"}`);
  }
  const decoded = cvToJSON(hexToCV(result.result));
  if (!decoded.success) {
    throw new Error(`${vaultContract}.${fn} returned (err u${decoded.value?.value})`);
  }
  return BigInt(decoded.value.value);
}

/**
 * The sBTC vault's supply APY in basis points (fractional), computed the way the
 * vault's calc-liquidity-rate does: borrow rate (get-interest-rate, bps) times
 * utilization (bps) times one minus the reserve fee (bps). Throws if a read fails.
 */
async function fetchZestApy(): Promise<number> {
  const [borrowRateBps, utilizationBps, reserveFeeBps] = await Promise.all([
    readVaultUint("get-interest-rate"),
    readVaultUint("get-utilization"),
    readVaultUint("get-fee-reserve"),
  ]);
  const apyBps =
    (Number(borrowRateBps) * Number(utilizationBps) * (10_000 - Number(reserveFeeBps))) / 1e8;
  state.stats.currentApy = apyBps;
  state.stats.lastApyFetch = new Date();
  return apyBps;
}

/** How long a deposit may be unknown to the API before it counts as dropped. */
const NOT_FOUND_GRACE_MS = 10 * 60_000;

/**
 * One status read of a deposit. "pending" while it is in the mempool; a
 * dropped or aborted transaction is reported with its status.
 */
async function checkTxOnce(
  txid: string,
  startedAt: Date
): Promise<{ state: "success" | "pending" | "failed"; detail: string }> {
  const status = await getHiroApi(NETWORK).getTransactionStatus(txid);
  if (status.status === "success") {
    return { state: "success", detail: `confirmed in block ${status.block_height}` };
  }
  if (status.status === "pending") {
    return { state: "pending", detail: status.status };
  }
  if (status.status === "not_found") {
    // Right after a broadcast the API may not have it yet. Past the grace
    // period it was dropped from the mempool and will never confirm.
    const waitedMs = Date.now() - startedAt.getTime();
    if (waitedMs < NOT_FOUND_GRACE_MS) return { state: "pending", detail: status.status };
    return {
      state: "failed",
      detail: `not found ${Math.round(waitedMs / 60_000)} min after broadcast (dropped from the mempool)`,
    };
  }
  return {
    state: "failed",
    detail: `${status.status}${status.vm_error ? `: ${status.vm_error}` : ""}`,
  };
}

/**
 * Execute with retry logic
 */
async function executeWithRetry<T>(
  operation: () => Promise<T>,
  operationName: string
): Promise<T> {
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await operation();
    } catch (error: any) {
      lastError = error;
      const isLastAttempt = attempt === MAX_RETRIES;

      if (isLastAttempt) {
        addLog("error", `${operationName} failed after ${MAX_RETRIES} attempts: ${error.message}`);
        throw error;
      }

      addLog("warning", `${operationName} attempt ${attempt} failed: ${error.message}. Retrying in ${RETRY_DELAY_MS / 1000}s...`);
      await sleep(RETRY_DELAY_MS * attempt); // Exponential backoff
    }
  }

  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True while a check runs, so a slow check and the next tick never overlap. */
let checkInFlight = false;

async function runYieldCheck(): Promise<void> {
  if (checkInFlight) {
    addLog("info", "Previous check still running, skipping this tick");
    return;
  }
  checkInFlight = true;
  try {
    await yieldCheck();
    state.stats.lastError = null;
  } catch (error: any) {
    addLog("error", `Check failed: ${error.message}`);
    state.stats.lastError = error.message;
  } finally {
    state.stats.lastCheck = new Date();
    state.stats.checksRun++;
    checkInFlight = false;
  }
}

/** One check. Throws on any failure, so runYieldCheck records it as lastError. */
async function yieldCheck(): Promise<void> {
  // A deposit from an earlier check: read its status once and wait for the next
  // tick while it is still pending, rather than blocking here.
  if (state.pendingTx) {
    const pending = state.pendingTx;
    const result = await checkTxOnce(pending.txid, pending.startedAt);
    if (result.state === "pending") {
      addLog("info", `Deposit ${pending.txid} still ${result.detail}; checking again next tick`);
      return;
    }
    state.pendingTx = null;
    if (result.state === "failed") {
      throw new Error(`Deposit ${pending.txid} failed: ${result.detail}`);
    }
    state.stats.totalDeposited += pending.amount;
    state.stats.depositsExecuted++;
    addLog("action", `Deposit ${pending.txid} ${result.detail}`);
    return;
  }

  const account = await getAccount();
  const zest = getZestProtocolService(NETWORK);

  const apy = await fetchZestApy();
  addLog("info", `Current Zest sBTC supply APY: ${formatApy(apy)}`);

  const walletBalance = await executeWithRetry(
    () => getSbtcBalance(account.address, NETWORK),
    "Fetch wallet balance"
  );
  addLog("info", `Wallet sBTC: ${formatSats(walletBalance)}`);

  const position = await executeWithRetry(
    () => zest.getUserPosition(ZEST_ASSETS.sBTC.token, account.address),
    "Fetch Zest position"
  );
  const shares = position ? BigInt(position.suppliedShares) : 0n;
  const supplied = await zest.sharesToUnderlying("sBTC", shares, account.address);
  addLog("info", `Zest supplied: ${formatSats(supplied)} (${shares} zsBTC shares)`);

  // Calculate amount to deposit (keep reserve if configured)
  const effectiveThreshold = state.config.minDepositThreshold + state.config.reserve;
  const depositAmount = walletBalance > state.config.reserve
    ? walletBalance - state.config.reserve
    : 0n;

  if (walletBalance >= effectiveThreshold && depositAmount > 0n) {
    addLog(
      "action",
      `Balance (${formatSats(walletBalance)}) above threshold (${formatSats(effectiveThreshold)}). ` +
      `Depositing ${formatSats(depositAmount)}${state.config.reserve > 0n ? `, keeping ${formatSats(state.config.reserve)} as reserve` : ""}...`
    );
    // Not retried: a supply that threw may still have been broadcast.
    const result = await zest.supply(account, state.config.asset, depositAmount);
    addLog("action", `Deposit tx submitted: ${result.txid}`);
    state.pendingTx = {
      txid: result.txid,
      type: "deposit",
      amount: depositAmount,
      startedAt: new Date(),
    };
  } else if (walletBalance > 0n && walletBalance < effectiveThreshold) {
    addLog(
      "info",
      `Balance (${formatSats(walletBalance)}) below threshold (${formatSats(effectiveThreshold)}). ` +
      `Need ${formatSats(effectiveThreshold - walletBalance)} more to deposit.`
    );
  } else {
    addLog("info", `No sBTC in wallet, nothing to deposit`);
  }
}

// ============================================================================
// MCP Tools
// ============================================================================

export function registerYieldHunterTools(server: McpServer): void {
  // Start yield hunting
  server.registerTool(
    "yield_hunter_start",
    {
      description: `Start autonomous yield hunting.

This will:
1. Monitor your wallet for sBTC
2. Automatically deposit sBTC to Zest Protocol when balance exceeds threshold
3. Keep a configurable reserve (default: 0, deposits all sBTC)
4. Wait for transaction confirmations before proceeding
5. Retry failed transactions with exponential backoff
6. Run continuously until stopped

Requires an unlocked wallet (use wallet_unlock first).
Only works on mainnet (Zest Protocol is mainnet-only).

Note: Stacks transaction fees are paid in STX, not sBTC.

Default settings:
- Deposit threshold: 10,000 sats (0.0001 sBTC)
- Reserve: 0 sats (deposit all sBTC to maximize yield)
- Check interval: 10 minutes`,
      inputSchema: z.object({
        threshold: satsInput.describe(
          "Minimum sBTC balance (in sats) before depositing. Default: 10000"
        ),
        reserve: satsInput.describe(
          "sBTC (in sats) to keep liquid, never deposited. Default: 0 (deposit all)"
        ),
        interval: intervalInput.describe(
          `Check interval in seconds, at least ${MIN_INTERVAL_SECONDS}. Default: 600 (10 minutes)`
        ),
      }),
    },
    async ({ threshold, reserve, interval }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            success: false,
            error: "Yield hunting only available on mainnet (Zest Protocol)",
          });
        }

        if (state.running) {
          return createJsonErrorResponse({
            success: false,
            error: "Yield hunter is already running",
            status: getStatusObject(),
          });
        }

        // Verify wallet is unlocked
        try {
          await getAccount();
        } catch {
          return createJsonErrorResponse({
            success: false,
            error:
              "Wallet not unlocked. Use wallet_unlock first to enable transactions.",
          });
        }

        // Apply config
        if (threshold !== undefined) {
          state.config.minDepositThreshold = BigInt(threshold);
        }
        if (reserve !== undefined) {
          state.config.reserve = BigInt(reserve);
        }
        if (interval !== undefined) {
          state.config.checkIntervalMs = interval * 1000;
        }

        // Read the APY before marking the hunter running, so a failed read
        // leaves it stopped instead of "running" with no schedule.
        const apy = await fetchZestApy();
        addLog("info", `Current Zest sBTC supply APY: ${formatApy(apy)}`);

        // Another start may have finished while the APY was read.
        if (state.running) {
          return createJsonErrorResponse({
            success: false,
            error: "Yield hunter is already running",
            status: getStatusObject(),
          });
        }
        state.running = true;
        addLog("info", "Yield hunter started");

        // Run first check immediately
        await runYieldCheck();

        // A stop during the first check: leave it stopped, with no schedule.
        if (!state.running) {
          return createJsonErrorResponse({
            success: false,
            error: "Yield hunter was stopped during its first check",
            status: getStatusObject(),
          });
        }

        // Schedule periodic checks
        state.intervalId = setInterval(async () => {
          if (state.running) {
            await runYieldCheck();
          }
        }, state.config.checkIntervalMs);

        return createJsonResponse({
          success: true,
          message: "Yield hunter started",
          config: {
            minDepositThreshold: state.config.minDepositThreshold.toString(),
            minDepositThresholdFormatted: formatSats(state.config.minDepositThreshold),
            reserve: state.config.reserve.toString(),
            reserveFormatted: formatSats(state.config.reserve),
            effectiveThreshold: (state.config.minDepositThreshold + state.config.reserve).toString(),
            effectiveThresholdFormatted: formatSats(state.config.minDepositThreshold + state.config.reserve),
            checkIntervalMs: state.config.checkIntervalMs,
            asset: state.config.asset,
          },
          currentApy: formatApy(apy),
          firstCheck: state.stats.lastError
            ? { error: state.stats.lastError }
            : { pendingDeposit: state.pendingTx?.txid ?? null },
          nextCheckIn: `${state.config.checkIntervalMs / 1000} seconds`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Stop yield hunting
  server.registerTool(
    "yield_hunter_stop",
    {
      description: `Stop autonomous yield hunting.

Stops the background process that monitors and deposits sBTC.
Your existing Zest positions remain untouched.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        if (!state.running) {
          return createJsonErrorResponse({
            success: false,
            error: "Yield hunter is not running",
          });
        }

        // Stop the interval
        if (state.intervalId) {
          clearInterval(state.intervalId);
          state.intervalId = null;
        }
        state.running = false;
        addLog("info", "Yield hunter stopped");

        return createJsonResponse({
          success: true,
          message: "Yield hunter stopped",
          stats: {
            checksRun: state.stats.checksRun,
            depositsExecuted: state.stats.depositsExecuted,
            totalDeposited: state.stats.totalDeposited.toString(),
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get yield hunter status
  server.registerTool(
    "yield_hunter_status",
    {
      description: `Get current yield hunter status.

Shows:
- Whether yield hunting is active
- Current configuration
- Statistics (checks run, deposits made)
- Recent activity logs
- Current Zest position`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const status = await getFullStatus();
        return createJsonResponse(status);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Configure yield hunter
  server.registerTool(
    "yield_hunter_configure",
    {
      description: `Configure yield hunter settings.

Adjust the deposit threshold, reserve, or check interval.
Changes take effect on the next check cycle.`,
      inputSchema: z.object({
        threshold: satsInput.describe("Minimum sBTC balance (in sats) before depositing"),
        reserve: satsInput.describe("sBTC (in sats) to keep liquid, never deposited"),
        interval: intervalInput.describe(`Check interval in seconds, at least ${MIN_INTERVAL_SECONDS}`),
      }),
    },
    async ({ threshold, reserve, interval }) => {
      try {
        const changes: string[] = [];

        if (threshold !== undefined) {
          state.config.minDepositThreshold = BigInt(threshold);
          changes.push(
            `Deposit threshold set to ${formatSats(state.config.minDepositThreshold)}`
          );
        }

        if (reserve !== undefined) {
          state.config.reserve = BigInt(reserve);
          changes.push(
            `Reserve set to ${formatSats(state.config.reserve)}`
          );
        }

        if (interval !== undefined) {
          state.config.checkIntervalMs = interval * 1000;
          changes.push(`Check interval set to ${interval} seconds`);

          // If running, restart the interval with new timing
          if (state.running && state.intervalId) {
            clearInterval(state.intervalId);
            state.intervalId = setInterval(async () => {
              if (state.running) {
                await runYieldCheck();
              }
            }, state.config.checkIntervalMs);
          }
        }

        if (changes.length === 0) {
          return createJsonErrorResponse({
            success: false,
            error: "No configuration changes specified",
            currentConfig: getConfigObject(),
          });
        }

        addLog("info", `Config updated: ${changes.join(", ")}`);

        return createJsonResponse({
          success: true,
          changes,
          config: getConfigObject(),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}

function getConfigObject() {
  return {
    minDepositThreshold: state.config.minDepositThreshold.toString(),
    minDepositThresholdFormatted: formatSats(state.config.minDepositThreshold),
    reserve: state.config.reserve.toString(),
    reserveFormatted: formatSats(state.config.reserve),
    effectiveThreshold: (state.config.minDepositThreshold + state.config.reserve).toString(),
    effectiveThresholdFormatted: formatSats(state.config.minDepositThreshold + state.config.reserve),
    checkIntervalMs: state.config.checkIntervalMs,
    checkIntervalFormatted: `${state.config.checkIntervalMs / 1000} seconds`,
    asset: state.config.asset,
  };
}

// ============================================================================
// Helpers
// ============================================================================

function getStatusObject() {
  return {
    running: state.running,
    config: getConfigObject(),
    stats: {
      lastCheck: state.stats.lastCheck?.toISOString() || null,
      totalDeposited: state.stats.totalDeposited.toString(),
      totalDepositedFormatted: formatSats(state.stats.totalDeposited),
      checksRun: state.stats.checksRun,
      depositsExecuted: state.stats.depositsExecuted,
      lastError: state.stats.lastError,
      currentApy: state.stats.currentApy !== null ? formatApy(state.stats.currentApy) : null,
      currentApyBps: state.stats.currentApy,
      lastApyFetch: state.stats.lastApyFetch?.toISOString() || null,
    },
    pendingTx: state.pendingTx ? {
      txid: state.pendingTx.txid,
      type: state.pendingTx.type,
      amount: state.pendingTx.amount.toString(),
      amountFormatted: formatSats(state.pendingTx.amount),
      startedAt: state.pendingTx.startedAt.toISOString(),
    } : null,
    recentLogs: state.logs.slice(0, 15),
  };
}

async function getFullStatus() {
  const status = getStatusObject();

  // Add current positions if on mainnet
  if (NETWORK === "mainnet") {
    try {
      const address = await getWalletAddress();
      const zest = getZestProtocolService(NETWORK);

      // Fetch all data in parallel
      const [position, walletBalance, apy] = await Promise.all([
        zest.getUserPosition(ZEST_ASSETS.sBTC.token, address),
        getSbtcBalance(address, NETWORK),
        fetchZestApy(),
      ]);

      const shares = BigInt(position?.suppliedShares || "0");
      const zestSupplied = await zest.sharesToUnderlying("sBTC", shares, address);
      const availableToDeposit = walletBalance > state.config.reserve
        ? walletBalance - state.config.reserve
        : 0n;

      return {
        ...status,
        network: NETWORK,
        wallet: address,
        currentPosition: {
          walletSbtc: walletBalance.toString(),
          walletSbtcFormatted: formatSats(walletBalance),
          availableToDeposit: availableToDeposit.toString(),
          availableToDepositFormatted: formatSats(availableToDeposit),
          reserve: state.config.reserve.toString(),
          reserveFormatted: formatSats(state.config.reserve),
          zestSupplied: zestSupplied.toString(),
          zestSuppliedFormatted: formatSats(zestSupplied),
          zestSuppliedShares: shares.toString(),
          zestBorrowed: position?.borrowed || "0",
        },
        currentApy: formatApy(apy),
        currentApyBps: apy,
        estimatedDailyYield: formatSats(BigInt(Math.floor((Number(zestSupplied) * apy) / (365 * 10_000)))),
        estimatedAnnualYield: formatSats(BigInt(Math.floor((Number(zestSupplied) * apy) / 10_000))),
      };
    } catch (error: any) {
      return {
        ...status,
        network: NETWORK,
        positionError: error.message,
      };
    }
  }

  return {
    ...status,
    network: NETWORK,
    note: "Zest Protocol only available on mainnet",
  };
}
