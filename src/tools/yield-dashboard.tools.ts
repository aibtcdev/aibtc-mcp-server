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
  standardPrincipalCV,
  uintCV,
  hexToCV,
  ClarityType,
  type ClarityValue,
} from "@stacks/transactions";
import { NETWORK } from "../services/x402.service.js";
import { getWalletAddress } from "../services/x402.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { getStackingService } from "../services/stacking.service.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";

// ============================================================================
// Constants
// ============================================================================

// Zest V1 (active on mainnet)
const ZEST_POOL_CONTRACT = "SP2VCQJGH7PHP2DJK7Z0V48AGBHQAW3R3ZW1QF4N";
const ZEST_POOL_NAME = "pool-borrow-v2-3";
const SBTC_TOKEN_ADDRESS = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4";
const SBTC_TOKEN_NAME = "sbtc-token";
const ZEST_CONTRACT_ID = `${ZEST_POOL_CONTRACT}.${ZEST_POOL_NAME}`;

// Zest V2 (rewards live, pool-read-supply pending)
const ZEST_V2_DEPLOYER = "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG";
const ZEST_V2_POOL_READ = "pool-read-supply";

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
const MAINNET_HIRO_API = "https://api.hiro.so";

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

// ============================================================================
// Protocol Readers
// ============================================================================

async function readZestPosition(walletAddress: string): Promise<ProtocolPosition> {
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
    const sbtcPrincipal = contractPrincipalCV(SBTC_TOKEN_ADDRESS, SBTC_TOKEN_NAME);

    const res = await hiro.callReadOnlyFunction(
      ZEST_CONTRACT_ID,
      "get-reserve-state",
      [sbtcPrincipal],
      ZEST_POOL_CONTRACT
    );

    if (!res.okay || !res.result) {
      throw new Error(`get-reserve-state failed: ${res.cause ?? "no result"}`);
    }
    const reserve = decodeTuple(res.result);
    // Zest v1 rates are 8-decimal fixed point (one-8 = 1e8 = 100%)
    pos.apyPct = Number(uintField(reserve, "current-liquidity-rate")) / 1e6;
    pos.details.totalBorrows = (
      uintField(reserve, "total-borrows-stable") +
      uintField(reserve, "total-borrows-variable")
    ).toString();

    const aToken = reserve["a-token-address"];
    if (aToken?.type !== ClarityType.PrincipalContract) {
      throw new Error("get-reserve-state returned no a-token contract");
    }
    const [aTokContract] = aToken.value.split(".");
    const balRes = await hiro.callReadOnlyFunction(
      aToken.value,
      "get-balance",
      [standardPrincipalCV(walletAddress)],
      aTokContract
    );
    if (!balRes.okay || !balRes.result) {
      throw new Error(`${aToken.value} get-balance failed: ${balRes.cause ?? "no result"}`);
    }
    const balCv = hexToCV(balRes.result.slice(2));
    if (balCv.type !== ClarityType.ResponseOk || balCv.value.type !== ClarityType.UInt) {
      throw new Error(`${aToken.value} get-balance returned an unexpected value`);
    }
    pos.valueSats = Number(balCv.value.value);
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

    if (res.okay && res.result) {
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
  // Hiro v3 splits balances per asset class: STX on its own endpoint,
  // fungible tokens as a cursor-paginated list. Rebuild the two values
  // this helper returns from those.
  const stxRes = await fetch(
    `${MAINNET_HIRO_API}/extended/v3/principals/${walletAddress}/balances/stx`
  );
  if (!stxRes.ok) {
    throw new Error(
      `Failed to fetch wallet balances for ${walletAddress}: HTTP ${stxRes.status}`
    );
  }
  const stxData = (await stxRes.json()) as { balance?: string };
  const stxMicroStx = parseInt(stxData.balance ?? "0", 10);

  const fungible_tokens: Record<string, { balance?: string }> = {};
  let ftCursor: string | null = null;
  do {
    const ftUrl = new URL(
      `${MAINNET_HIRO_API}/extended/v3/principals/${walletAddress}/balances/ft`
    );
    ftUrl.searchParams.set("limit", "50");
    if (ftCursor) ftUrl.searchParams.set("cursor", ftCursor);
    const ftRes = await fetch(ftUrl);
    if (!ftRes.ok) {
      throw new Error(
        `Failed to fetch wallet balances for ${walletAddress}: HTTP ${ftRes.status}`
      );
    }
    const ftPage = (await ftRes.json()) as {
      cursor?: { next: string | null };
      results?: Array<{ asset_identifier: string; balance: string }>;
    };
    for (const holding of ftPage.results ?? []) {
      fungible_tokens[holding.asset_identifier] = { balance: holding.balance };
    }
    ftCursor = ftPage.cursor?.next ?? null;
  } while (ftCursor);

  const sbtcKey = Object.keys(fungible_tokens).find((k) =>
    k.toLowerCase().includes("sbtc")
  );
  const sbtcSats = sbtcKey
    ? parseInt(fungible_tokens[sbtcKey]?.balance ?? "0", 10)
    : 0;
  return { stxMicroStx, sbtcSats };
}

async function checkZestV2(): Promise<boolean> {
  try {
    const res = await fetch(
      `${MAINNET_HIRO_API}/v2/contracts/interface/${ZEST_V2_DEPLOYER}/${ZEST_V2_POOL_READ}`,
      { method: "GET" }
    );
    return res.status === 200;
  } catch {
    return false;
  }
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
          return createJsonResponse({
            error: "yield-dashboard is mainnet-only. Set NETWORK=mainnet to use this skill.",
            network: NETWORK,
          });
        }

        const walletAddress = await getWalletAddress();

        const [zest, alex, bitflow, stacking, balances, v2Ready] = await Promise.all([
          readZestPosition(walletAddress),
          readAlexPosition(walletAddress),
          readBitflowPosition(walletAddress),
          readStackingPosition(walletAddress),
          getWalletBalances(walletAddress),
          checkZestV2(),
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
            },
            alex: {
              valueSats: alex.valueSats,
              apyPct: alex.apyPct,
            },
            bitflow: {
              valueSats: bitflow.valueSats,
              apyPct: bitflow.apyPct,
            },
            stacking: {
              valueMicroStx: stacking.valueSats,
              valueStx: stacking.valueSats / 1_000_000,
              apyPct: stacking.apyPct,
            },
          },
          walletSbtcSats: balances.sbtcSats,
          walletStxMicroStx: balances.stxMicroStx,
          zestV2Ready: v2Ready,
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
          return createJsonResponse({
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
- Zest Protocol: on-chain reserve state (current-liquidity-rate, Ray units)
- ALEX DEX: null — no live APY source
- Bitflow: null — no public pool APY endpoint
- STX Stacking: null — pox-5 rewards are sBTC, paid per signer manager

Mainnet data only (contract addresses are mainnet-specific).`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        // APY breakdown does not require a wallet — use burn address as dummy
        const dummyAddress = "SP000000000000000000002Q6VF78";

        const [zest, alex, bitflow, v2Ready] = await Promise.all([
          readZestPosition(dummyAddress),
          readAlexPosition(dummyAddress),
          readBitflowPosition(dummyAddress),
          checkZestV2(),
        ]);

        return createJsonResponse({
          timestamp: new Date().toISOString(),
          rates: [
            {
              protocol: "Zest Protocol",
              asset: "sBTC",
              supplyApyPct: zest.apyPct,
              riskScore: zest.riskScore,
            },
            {
              protocol: "ALEX DEX",
              asset: "aBTC/STX LP",
              apyPct: alex.apyPct,
              riskScore: alex.riskScore,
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
          zestV2Ready: v2Ready,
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
          return createJsonResponse({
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

        const totalValue = positions.reduce((s, p) => s + p.valueSats, 0);
        const keys = ["zest", "alex", "bitflow", "stacking"];
        const currentAllocation: Record<string, number> = {};
        positions.forEach((p, i) => {
          currentAllocation[keys[i]] =
            totalValue > 0 ? Math.round((p.valueSats / totalValue) * 100) : 0;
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
          const diff = suggested[key] - (currentAllocation[key] || 0);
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
