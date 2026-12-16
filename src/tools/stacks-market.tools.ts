/**
 * Stacks Market prediction market tools
 *
 * Redeem and position tools for the market-factory-v18-bias prediction market
 * contract. stacksmarket.app and its API no longer resolve and no market is
 * open, so only the on-chain exit path is kept:
 *
 * - stacks_market_redeem        — Redeem winning shares after market resolution
 * - stacks_market_get_position  — Check YES/NO share balances for any address
 */

import { confirmedTxResponse } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NETWORK } from "../config/networks.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import { getAccount, getWalletAddress } from "../services/x402.service.js";
import { callContract } from "../transactions/builder.js";
import {
  uintCV,
  principalCV,
  PostConditionMode,

  deserializeCV,
  ClarityType,
  type ClarityValue,
  cvToJSON,
} from "@stacks/transactions";
import { getHiroApi } from "../services/hiro-api.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MARKET_CONTRACT_ADDRESS = "SP3N5CN0PE7YRRP29X7K9XG22BT861BRS5BN8HFFA";
const MARKET_CONTRACT_NAME = "market-factory-v18-bias";
const MARKET_CONTRACT_ID = `${MARKET_CONTRACT_ADDRESS}.${MARKET_CONTRACT_NAME}`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A read-only call on the market contract, as the deserialized Clarity value. */
async function readMarket(functionName: string, args: ClarityValue[]): Promise<ClarityValue> {
  const res = await getHiroApi(NETWORK).callReadOnlyFunction(
    MARKET_CONTRACT_ID,
    functionName,
    args,
    MARKET_CONTRACT_ADDRESS
  );
  if (!res.okay || !res.result) {
    throw new Error(`${MARKET_CONTRACT_ID}::${functionName} failed: ${res.cause ?? "no result"}`);
  }
  const hex = res.result.startsWith("0x") ? res.result.slice(2) : res.result;
  return deserializeCV(Buffer.from(hex, "hex"));
}

function asciiValue(cv: ClarityValue, what: string): string {
  if (cv.type !== ClarityType.StringASCII) {
    throw new Error(`${what}: expected string-ascii, got ${JSON.stringify(cvToJSON(cv))}`);
  }
  return cv.value;
}

/** A `uint` read-only result (hex-serialized Clarity value) as a string, exact. */
function readUint(hexResult: string | undefined, what: string): string {
  if (!hexResult) throw new Error(`${what}: read-only call returned no result`);
  const hex = hexResult.startsWith("0x") ? hexResult.slice(2) : hexResult;
  const cv = deserializeCV(Buffer.from(hex, "hex"));
  if (cv.type !== ClarityType.UInt) {
    throw new Error(`${what}: expected uint, got ${JSON.stringify(cvToJSON(cv))}`);
  }
  return cv.value.toString();
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

/** A market id is an on-chain uint (epoch-ms timestamp); reject anything BigInt cannot read as one. */
const marketIdSchema = z.string().refine(
  (v) => {
    try {
      return v.trim() !== "" && BigInt(v) >= 0n;
    } catch {
      return false;
    }
  },
  { message: "market_id must be a non-negative integer (the market's epoch-ms id)" }
);

export function registerStacksMarketTools(server: McpServer): void {
  // ==========================================================================
  // stacks_market_redeem
  // ==========================================================================

  server.registerTool(
    "stacks_market_redeem",
    {
      description: `Redeem winning shares after a Stacks Market prediction market is resolved.

Call this after the market has been resolved to claim STX for the winning side shares you hold.

Requires an unlocked wallet. Only available on mainnet.`,
      inputSchema: z.object({
        market_id: marketIdSchema
          .describe("Market ID (epoch ms timestamp) of the resolved market"),
      }),
    },
    async ({ market_id }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Stacks Market is only available on mainnet",
            network: NETWORK,
          });
        }

        const account = await getAccount();
        // redeem aborts with (err u104) unless the market is resolved and (err u105)
        // when the caller holds no winning shares; both still cost the fee.
        const m = uintCV(BigInt(market_id));
        const status = asciiValue(await readMarket("get-status", [m]), "get-status");
        if (status !== "resolved") {
          throw new Error(
            `Market ${market_id} status is "${status}", not "resolved"; redeem would abort with (err u104).`
          );
        }
        const outcome = asciiValue(await readMarket("get-outcome", [m]), "get-outcome");
        const balanceFn = outcome === "YES" ? "get-yes-balance" : "get-no-balance";
        const balanceCv = await readMarket(balanceFn, [m, principalCV(account.address)]);
        if (balanceCv.type !== ClarityType.UInt) {
          throw new Error(`${balanceFn}: expected uint, got ${JSON.stringify(cvToJSON(balanceCv))}`);
        }
        if (BigInt(balanceCv.value) === 0n) {
          throw new Error(
            `${account.address} holds no ${outcome === "YES" ? "YES" : "NO"} shares in market ${market_id} ` +
              `(outcome "${outcome}", ${balanceFn} returned u0); redeem would abort with (err u105).`
          );
        }
        const result = await callContract(account, {
          contractAddress: MARKET_CONTRACT_ADDRESS,
          contractName: MARKET_CONTRACT_NAME,
          functionName: "redeem",
          functionArgs: [uintCV(BigInt(market_id))],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (pays out winnings).
          callerSpendCaps: { ustx: 0n, sats: 0n },
        });

        return await confirmedTxResponse(result.txid, {
          action: "redeem",
          market_id,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // stacks_market_get_position
  // ==========================================================================

  server.registerTool(
    "stacks_market_get_position",
    {
      description: `Check YES and NO share balances for an address in a Stacks Market prediction market.

If no address is provided, uses the currently configured wallet address.
No wallet required when an address is explicitly supplied.

Note: Stacks Market is only available on mainnet.`,
      inputSchema: z.object({
        market_id: marketIdSchema
          .describe("Market ID (epoch ms timestamp)"),
        address: z
          .string()
          .optional()
          .describe(
            "Stacks address to check position for. Uses configured wallet if not provided."
          ),
      }),
    },
    async ({ market_id, address }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Stacks Market is only available on mainnet",
            network: NETWORK,
          });
        }

        const walletAddress = address || (await getWalletAddress());

        const hiro = getHiroApi(NETWORK);
        const [yesRes, noRes] = await Promise.all([
          hiro.callReadOnlyFunction(
            MARKET_CONTRACT_ID,
            "get-yes-balance",
            [uintCV(BigInt(market_id)), principalCV(walletAddress)],
            MARKET_CONTRACT_ADDRESS
          ),
          hiro.callReadOnlyFunction(
            MARKET_CONTRACT_ID,
            "get-no-balance",
            [uintCV(BigInt(market_id)), principalCV(walletAddress)],
            MARKET_CONTRACT_ADDRESS
          ),
        ]);

        if (!yesRes.okay) {
          throw new Error(
            `Failed to fetch YES balance for market ${market_id}: ${yesRes.cause ?? "unknown error"}`
          );
        }
        if (!noRes.okay) {
          throw new Error(
            `Failed to fetch NO balance for market ${market_id}: ${noRes.cause ?? "unknown error"}`
          );
        }

        const yesBalance = readUint(yesRes.result, `get-yes-balance for market ${market_id}`);
        const noBalance = readUint(noRes.result, `get-no-balance for market ${market_id}`);

        return createJsonResponse({
          network: NETWORK,
          market_id,
          address: walletAddress,
          position: {
            yes_shares: yesBalance,
            no_shares: noBalance,
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
