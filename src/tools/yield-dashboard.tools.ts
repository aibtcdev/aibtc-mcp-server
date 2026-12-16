/**
 * Yield Dashboard MCP tools
 *
 * Read-only cross-protocol DeFi yield aggregation across Zest Protocol,
 * ALEX DEX, Bitflow, and STX Stacking. Mainnet-only.
 *
 * Tools:
 * - yield_dashboard_overview      — Portfolio summary: total value, weighted APY, per-protocol breakdown
 * - yield_dashboard_positions     — Detailed per-protocol position data
 * - yield_dashboard_apy_breakdown — Current APY rates across all protocols (no wallet needed)
 * - yield_dashboard_rebalance     — Rebalance suggestions based on risk-adjusted yield
 *
 * Mirrors the yield-dashboard skill (aibtcdev/skills/yield-dashboard/).
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  contractPrincipalCV,
  principalCV,
  uintCV,
  hexToCV,
  ClarityType,
  type ClarityValue,
} from "@stacks/transactions";
import { NETWORK } from "../services/x402.service.js";
import { getWalletAddress } from "../services/x402.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { getStackingService } from "../services/stacking.service.js";
import { getZestProtocolService } from "../services/zest.service.js";
import { ZEST_V2_DEPLOYER } from "../config/contracts.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";

// ============================================================================
// Constants
// ============================================================================

// Zest v2: sBTC vault and the data helper that reports per-asset APYs
const SBTC_TOKEN_ID = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const ZEST_SBTC_VAULT = `${ZEST_V2_DEPLOYER}.v0-vault-sbtc`;
const ZEST_DATA = `${ZEST_V2_DEPLOYER}.v0-5-data`;

// ALEX AMM
const ALEX_CONTRACT = "SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM";
const ALEX_POOL_NAME = "amm-pool-v2-01";
const ALEX_CONTRACT_ID = `${ALEX_CONTRACT}.${ALEX_POOL_NAME}`;
const ALEX_TOKEN_X_ADDRESS = "SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM";
const ALEX_TOKEN_X_NAME = "token-wstx-v2";
const ALEX_TOKEN_Y_ADDRESS = "SP2XD7417HGPRTREMKF748VNEQPDRR0RMANB7X1NK";
const ALEX_TOKEN_Y_NAME = "token-abtc";
const ALEX_FACTOR = 100_000_000;

// Mainnet Hiro API base URL (direct — not network-switched, this skill is mainnet-only)

// ============================================================================
// Types
// ============================================================================

interface ProtocolPosition {
  protocol: string;
  asset: string;
  valueSats: number;
  valueUnit: "sats" | "microSTX";
  /** Live APY, or null when no live source exists (never an estimate). */
  apyPct: number | null;
  riskScore: number;
  details: Record<string, unknown>;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Decode a read-only result that is `(ok (tuple ...))` or a bare tuple and
 * return its fields as ClarityValues.
 */
function decodeTuple(result: string): Record<string, ClarityValue> {
  let cv = hexToCV(result.startsWith("0x") ? result.slice(2) : result);
  if (cv.type === ClarityType.ResponseOk) cv = cv.value;
  if (cv.type !== ClarityType.Tuple) {
    throw new Error(`Expected a tuple result, got ${cv.type}`);
  }
  return cv.value;
}

function uintField(fields: Record<string, ClarityValue>, name: string): bigint {
  const cv = fields[name];
  if (!cv || cv.type !== ClarityType.UInt) {
    throw new Error(`Missing uint field "${name}"`);
  }
  return BigInt(cv.value);
}

function formatBtc(sats: number): string {
  return (sats / 1e8).toFixed(8);
}

function formatStxAmount(microStx: number): string {
  return (microStx / 1e6).toFixed(6);
}

/** The read error of a position, when it has one, for the tool output. */
function readError(p: ProtocolPosition): { error?: string } {
  return p.details.error ? { error: String(p.details.error) } : {};
}

// ============================================================================
// Protocol Readers
// ============================================================================

/** walletAddress null reads the rates only (no wallet position). */
async function readZestPosition(walletAddress: string | null): Promise<ProtocolPosition> {
  const pos: ProtocolPosition = {
    protocol: "Zest Protocol",
    asset: "sBTC",
    valueSats: 0,
    valueUnit: "sats",
    apyPct: null,
    riskScore: 20,
    details: {},
  };

  try {
    const hiro = getHiroApi("mainnet");
    const read = async (contract: string, fn: string, args: ClarityValue[]) => {
      const res = await hiro.callReadOnlyFunction(contract, fn, args, walletAddress ?? ZEST_DATA.split(".")[0]);
      if (!res.okay || !res.result) {
        throw new Error(`${contract}.${fn} failed: ${res.cause ?? "no result"}`);
      }
      return res.result;
    };

    // supply-apy is in basis points (v0-5-data BPS = u10000)
    const apys = decodeTuple(await read(ZEST_DATA, "get-asset-apys", [principalCV(SBTC_TOKEN_ID)]));
    pos.apyPct = Number(uintField(apys, "supply-apy")) / 100;
    pos.details.borrowApyPct = Number(uintField(apys, "borrow-apy")) / 100;
    pos.details.utilizationPct = Number(uintField(apys, "utilization")) / 100;
    if (walletAddress === null) return pos;

    // zsBTC shares: those held as collateral plus any loose in the wallet
    const position = await getZestProtocolService("mainnet").getUserPosition("sBTC", walletAddress);
    const collateralShares = BigInt(position?.suppliedShares ?? "0");
    const looseRes = hexToCV(await read(ZEST_SBTC_VAULT, "get-balance", [principalCV(walletAddress)]));
    if (looseRes.type !== ClarityType.ResponseOk || looseRes.value.type !== ClarityType.UInt) {
      throw new Error(`${ZEST_SBTC_VAULT}.get-balance returned an unexpected value`);
    }
    const shares = collateralShares + BigInt(looseRes.value.value);
    pos.details.shares = shares.toString();

    if (shares > 0n) {
      const assetsRes = hexToCV(await read(ZEST_SBTC_VAULT, "convert-to-assets", [uintCV(shares)]));
      const assets = assetsRes.type === ClarityType.ResponseOk ? assetsRes.value : assetsRes;
      if (assets.type !== ClarityType.UInt) {
        throw new Error(`${ZEST_SBTC_VAULT}.convert-to-assets returned an unexpected value`);
      }
      pos.valueSats = Number(assets.value);
    }
  } catch (e) {
    pos.details.error = String(e);
  }

  return pos;
}

async function readAlexPosition(_walletAddress: string): Promise<ProtocolPosition> {
  const pos: ProtocolPosition = {
    protocol: "ALEX DEX",
    asset: "aBTC/STX LP",
    valueSats: 0,
    valueUnit: "sats",
    apyPct: null,
    riskScore: 50,
    details: {},
  };

  try {
    const hiro = getHiroApi("mainnet");
    const res = await hiro.callReadOnlyFunction(
      ALEX_CONTRACT_ID,
      "get-pool-details",
      [
        contractPrincipalCV(ALEX_TOKEN_X_ADDRESS, ALEX_TOKEN_X_NAME),
        contractPrincipalCV(ALEX_TOKEN_Y_ADDRESS, ALEX_TOKEN_Y_NAME),
        uintCV(ALEX_FACTOR),
      ],
      ALEX_CONTRACT
    );

    if (!res.okay || !res.result) {
      throw new Error(`${ALEX_CONTRACT_ID}.get-pool-details failed: ${res.cause}`);
    }
    {
      const pool = decodeTuple(res.result);
      const balX = uintField(pool, "balance-x");
      const balY = uintField(pool, "balance-y");
      const totalSupply = uintField(pool, "total-supply");
      pos.details.poolBalanceX = balX.toString();
      pos.details.poolBalanceY = balY.toString();
      pos.details.poolTotalSupply = totalSupply.toString();
      pos.details.apySource = "unavailable: no live APY source for ALEX AMM v2";
      pos.details.note =
        "ALEX AMM v2 does not expose user LP positions via read-only calls. " +
        `Pool total supply: ${totalSupply.toString()} units. ` +
        `Pool aBTC balance: ${Number(balY).toLocaleString()} (ALEX fixed-point). ` +
        "valueSats requires on-chain user position tracking not yet available.";
    }
  } catch (e) {
    pos.details.error = String(e);
  }

  return pos;
}

async function readBitflowPosition(_walletAddress: string): Promise<ProtocolPosition> {
  const pos: ProtocolPosition = {
    protocol: "Bitflow",
    asset: "sBTC",
    valueSats: 0,
    valueUnit: "sats",
    apyPct: null,
    riskScore: 35,
    details: {},
  };

  // Bitflow's public pools API (app.bitflow.finance/api/pools) is gone and the
  // SDK gateway exposes no APY/TVL, so there is no live rate to report.
  pos.details.apySource = "unavailable: Bitflow publishes no pool APY endpoint";
  return pos;
}

async function readStackingPosition(walletAddress: string): Promise<ProtocolPosition> {
  const pos: ProtocolPosition = {
    protocol: "STX Stacking",
    asset: "STX",
    valueSats: 0,
    valueUnit: "microSTX",
    apyPct: null,
    riskScore: 10,
    details: {},
  };

  try {
    const info = await getStackingService("mainnet").getStakerInfo(walletAddress);
    if (info) {
      pos.valueSats = Number(info.amountUstx);
      pos.details.apySource = "unavailable: pox-5 rewards are sBTC paid per signer manager";
      pos.details.stakerInfo = {
        signerManager: info.signerManager,
        firstRewardCycle: info.firstRewardCycle,
        numCycles: info.numCycles,
        unlockCycle: info.unlockCycle,
        unlockBurnHeight: info.unlockBurnHeight,
      };
    }
  } catch (e) {
    pos.details.error = String(e);
  }

  return pos;
}

async function getWalletBalances(
  walletAddress: string
): Promise<{ stxMicroStx: number; sbtcSats: number }> {
  const hiro = getHiroApi("mainnet");
  const [stx, holdings] = await Promise.all([
    hiro.getStxBalance(walletAddress),
    hiro.getFungibleTokenBalances(walletAddress),
  ]);
  const stxMicroStx = parseInt(stx.balance ?? "0", 10);
  // Match the sBTC token exactly: a substring match also hits zsBTC and other
  // sBTC wrappers, and v3 returns holdings sorted by balance.
  const sbtc = holdings.find((h) =>
    h.asset_identifier.startsWith(`${SBTC_TOKEN_ID}::`)
  );
  const sbtcSats = sbtc ? parseInt(sbtc.balance ?? "0", 10) : 0;
  return { stxMicroStx, sbtcSats };
}

// ============================================================================
// MCP Tools
// ============================================================================

export function registerYieldDashboardTools(server: McpServer): void {
  // --- overview ---
  server.registerTool(
    "yield_dashboard_overview",
    {
      description: `Portfolio overview across Stacks DeFi protocols.

Aggregates positions across Zest Protocol (sBTC lending), ALEX DEX (AMM LP),
Bitflow (DEX LP), and STX Stacking. Returns total value, weighted APY, and
per-protocol breakdown.

Read-only. Mainnet-only. Requires an unlocked wallet for address context.

Note: ALEX LP and Bitflow LP position values are 0 — these protocols do not
expose user LP positions via read-only calls. Only Zest has a live APY; ALEX,
Bitflow and Stacking report apyPct: null.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "yield-dashboard is mainnet-only. Set NETWORK=mainnet to use this skill.",
            network: NETWORK,
          });
        }

        const walletAddress = await getWalletAddress();

        const [zest, alex, bitflow, stacking, balances] = await Promise.all([
          readZestPosition(walletAddress),
          readAlexPosition(walletAddress),
          readBitflowPosition(walletAddress),
          readStackingPosition(walletAddress),
          getWalletBalances(walletAddress),
        ]);

        const positions = [zest, alex, bitflow, stacking];
        const satsPositions = positions.filter((p) => p.valueUnit === "sats");
        const stxPositions = positions.filter((p) => p.valueUnit === "microSTX");
        const totalValueSats = satsPositions.reduce((sum, p) => sum + p.valueSats, 0);
        const totalValueMicroStx = stxPositions.reduce((sum, p) => sum + p.valueSats, 0);
        // Weighted only over value whose APY is known; value without a live APY
        // is reported separately rather than counted at 0% or an estimate.
        const ratedPositions = satsPositions.filter((p) => p.apyPct !== null);
        const ratedValueSats = ratedPositions.reduce((sum, p) => sum + p.valueSats, 0);
        const weightedApyPct =
          ratedValueSats > 0
            ? ratedPositions.reduce(
                (sum, p) => sum + (p.apyPct as number) * (p.valueSats / ratedValueSats),
                0
              )
            : null;

        return createJsonResponse({
          walletAddress,
          totalValueSats,
          totalValueBtc: formatBtc(totalValueSats),
          totalValueMicroStx,
          totalValueStx: totalValueMicroStx / 1_000_000,
          weightedApyPct:
            weightedApyPct === null ? null : Math.round(weightedApyPct * 100) / 100,
          unratedValueSats: totalValueSats - ratedValueSats,
          note:
            "totalValueSats excludes STX stacking (different unit). See totalValueStx separately. " +
            "weightedApyPct covers only positions with a live APY; unratedValueSats is excluded. " +
            "apyPct is null where no live source exists.",
          protocols: {
            zest: {
              valueSats: zest.valueSats,
              apyPct: zest.apyPct,
              ...readError(zest),
            },
            alex: {
              valueSats: alex.valueSats,
              apyPct: alex.apyPct,
              ...readError(alex),
            },
            bitflow: {
              valueSats: bitflow.valueSats,
              apyPct: bitflow.apyPct,
              ...readError(bitflow),
            },
            stacking: {
              valueMicroStx: stacking.valueSats,
              valueStx: stacking.valueSats / 1_000_000,
              apyPct: stacking.apyPct,
              ...readError(stacking),
            },
          },
          walletSbtcSats: balances.sbtcSats,
          walletStxMicroStx: balances.stxMicroStx,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- positions ---
  server.registerTool(
    "yield_dashboard_positions",
    {
      description: `Detailed per-protocol DeFi position data.

Returns an array of positions across Zest Protocol, ALEX DEX, Bitflow, and
STX Stacking. Each position includes protocol, asset, value, APY, risk score,
and protocol-specific details.

Read-only. Mainnet-only. Requires an unlocked wallet for address context.

Known limitations:
- ALEX LP and Bitflow LP: valueSats shows 0 (protocol does not expose user
  LP balances via read-only calls).
- apyPct is null for ALEX, Bitflow and Stacking (no live source).
- Stacking: denominated in microSTX, not sats.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "yield-dashboard is mainnet-only. Set NETWORK=mainnet to use this skill.",
            network: NETWORK,
          });
        }

        const walletAddress = await getWalletAddress();

        const positions = await Promise.all([
          readZestPosition(walletAddress),
          readAlexPosition(walletAddress),
          readBitflowPosition(walletAddress),
          readStackingPosition(walletAddress),
        ]);

        return createJsonResponse({
          walletAddress,
          positions: positions.map((p) => ({
            protocol: p.protocol,
            asset: p.asset,
            ...(p.valueUnit === "sats"
              ? { valueSats: p.valueSats, valueBtc: formatBtc(p.valueSats) }
              : {
                  valueMicroStx: p.valueSats,
                  valueStx: formatStxAmount(p.valueSats),
                }),
            apyPct: p.apyPct,
            riskScore: p.riskScore,
            details: p.details,
          })),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- apy-breakdown ---
  server.registerTool(
    "yield_dashboard_apy_breakdown",
    {
      description: `Current APY rates across all supported Stacks DeFi protocols.

Returns live APY data for Zest Protocol (sBTC lending), ALEX DEX (aBTC/STX LP),
Bitflow (sBTC LP), and STX Stacking. No wallet required — pure market data.

Data sources:
- Zest Protocol: v0-5-data.get-asset-apys supply-apy for sBTC (basis points)
- ALEX DEX: null — no live APY source
- Bitflow: null — no public pool APY endpoint
- STX Stacking: null — pox-5 rewards are sBTC, paid per signer manager

Mainnet data only (contract addresses are mainnet-specific).`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        // Rates only: no wallet position is read.
        const [zest, alex, bitflow] = await Promise.all([
          readZestPosition(null),
          readAlexPosition(ALEX_CONTRACT),
          readBitflowPosition(ALEX_CONTRACT),
        ]);

        return createJsonResponse({
          timestamp: new Date().toISOString(),
          rates: [
            {
              protocol: "Zest Protocol",
              asset: "sBTC",
              supplyApyPct: zest.apyPct,
              riskScore: zest.riskScore,
              ...readError(zest),
            },
            {
              protocol: "ALEX DEX",
              asset: "aBTC/STX LP",
              apyPct: alex.apyPct,
              riskScore: alex.riskScore,
              ...readError(alex),
            },
            {
              protocol: "Bitflow",
              asset: "sBTC",
              apyPct: bitflow.apyPct,
              riskScore: bitflow.riskScore,
            },
            {
              protocol: "STX Stacking",
              asset: "STX",
              apyPct: null,
              riskScore: 10,
            },
          ],
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- rebalance ---
  server.registerTool(
    "yield_dashboard_rebalance",
    {
      description: `Rebalance suggestions based on risk-adjusted yield.

Reads current positions across all protocols, compares to optimal allocation
for the chosen risk tolerance, and returns actionable suggestions.

Risk tolerance levels:
- low:    Zest 40%, ALEX 10%, Bitflow 10%, Stacking 40%
- medium: Zest 45%, ALEX 20%, Bitflow 15%, Stacking 20% (default)
- high:   Zest 50%, ALEX 30%, Bitflow 20%, Stacking 0%

Read-only. Mainnet-only. Requires an unlocked wallet for address context.`,
      inputSchema: z.object({
        riskTolerance: z
          .enum(["low", "medium", "high"])
          .optional()
          .default("medium")
          .describe("Risk tolerance level: low, medium, or high (default: medium)"),
      }),
    },
    async ({ riskTolerance }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "yield-dashboard is mainnet-only. Set NETWORK=mainnet to use this skill.",
            network: NETWORK,
          });
        }

        const walletAddress = await getWalletAddress();

        const positions = await Promise.all([
          readZestPosition(walletAddress),
          readAlexPosition(walletAddress),
          readBitflowPosition(walletAddress),
          readStackingPosition(walletAddress),
        ]);

        // An allocation built from a position that failed to read would advise
        // from a 0, so refuse instead.
        const failed = positions.filter((p) => p.details.error);
        if (failed.length > 0) {
          throw new Error(
            "Could not read every position: " +
              failed.map((p) => `${p.protocol}: ${p.details.error}`).join("; ")
          );
        }

        // Stacking is in micro-STX and there is no price source to convert it,
        // so allocations are over the sats positions only.
        const keys = ["zest", "alex", "bitflow", "stacking"];
        const totalValue = positions
          .filter((p) => p.valueUnit === "sats")
          .reduce((s, p) => s + p.valueSats, 0);
        const currentAllocation: Record<string, number | null> = {};
        positions.forEach((p, i) => {
          currentAllocation[keys[i]] =
            p.valueUnit !== "sats" ? null : totalValue > 0 ? Math.round((p.valueSats / totalValue) * 100) : 0;
        });

        const targets: Record<string, Record<string, number>> = {
          low: { zest: 40, alex: 10, bitflow: 10, stacking: 40 },
          medium: { zest: 45, alex: 20, bitflow: 15, stacking: 20 },
          high: { zest: 50, alex: 30, bitflow: 20, stacking: 0 },
        };
        const riskLevel = riskTolerance ?? "medium";
        const suggested = targets[riskLevel] ?? targets["medium"];

        const suggestions: string[] = [];
        for (const key of keys) {
          const current = currentAllocation[key];
          if (current === null) continue;
          const diff = suggested[key] - current;
          if (Math.abs(diff) >= 5) {
            const protocol = positions[keys.indexOf(key)].protocol;
            if (diff > 0) {
              suggestions.push(
                `Consider increasing ${protocol} allocation by ~${diff}%`
              );
            } else {
              suggestions.push(
                `Consider reducing ${protocol} allocation by ~${Math.abs(diff)}%`
              );
            }
          }
        }

        if (suggestions.length === 0) {
          suggestions.push(
            "Current allocation is close to optimal for your risk tolerance."
          );
        }

        const zestApy = positions[0].apyPct;
        if (zestApy !== null && zestApy > 6) {
          suggestions.push(
            `Zest APY is elevated at ${zestApy.toFixed(1)}% — good time to increase lending allocation`
          );
        }
        if (riskLevel !== "high") {
          suggestions.push(
            "ALEX LP carries impermanent loss risk if STX/BTC price diverges significantly"
          );
        }

        return createJsonResponse({
          walletAddress,
          riskTolerance: riskLevel,
          totalValueSats: totalValue,
          currentAllocation,
          stackingMicroStx: positions[3].valueSats,
          note:
            "currentAllocation covers sats positions only; stacking is in STX (stackingMicroStx) " +
            "with no price source to convert it, so it is null and not compared to its target.",
          suggestedAllocation: suggested,
          suggestions,
          positions: positions.map((p) => ({
            protocol: p.protocol,
            apyPct: p.apyPct,
            riskScore: p.riskScore,
          })),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
