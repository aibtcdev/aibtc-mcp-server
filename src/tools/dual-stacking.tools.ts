import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  uintCV,
  principalCV,
  type ClarityValue,
  deserializeCV,
  cvToJSON,
} from "@stacks/transactions";
import { getWalletAddress, NETWORK } from "../services/x402.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DUAL_STACKING_ADDRESS = "SP1HFCRKEJ8BYW4D0E3FAWHFDX8A25PPAA83HWWZ9";
const DUAL_STACKING_CONTRACT = "dual-stacking-v2_0_4";
const DUAL_STACKING_CONTRACT_ID = `${DUAL_STACKING_ADDRESS}.${DUAL_STACKING_CONTRACT}`;

/**
 * Dual Stacking ended at Bitcoin block 966,350 (2026-09-10), when Bitcoin
 * Staking opened its Genesis bond; rewards accrued through that block were
 * paid in a final distribution. Source: https://docs.stacks.co/learn/dual-stacking
 */
const PROGRAM_ENDED = {
  ended: true,
  endedAtBurnHeight: 966_350,
  endedOn: "2026-09-10",
  docs: "https://docs.stacks.co/learn/dual-stacking",
  successor: "Bitcoin Staking (PoX-5)",
  successorDocs: "https://docs.stacks.co/learn/bitcoin-staking",
  note:
    "Dual Stacking has ended. Enrollment and opt-out are closed; use dual_stacking_get_rewards to read past cycle rewards.",
} as const;

/** Refusal for the write tools: nothing is signed or sent. */
function programEndedError(action: "enroll" | "opt-out"): Error {
  return new Error(
    `Dual Stacking has ended (Bitcoin block 966,350, ${PROGRAM_ENDED.endedOn}), so ${action} is no longer offered ` +
      `and nothing was sent. Past cycle rewards can still be read with dual_stacking_get_rewards. ` +
      `See ${PROGRAM_ENDED.docs}. For BTC yield today see ${PROGRAM_ENDED.successorDocs}.`
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Unwrap a `cvToJSON` tuple into its field map.
 *
 * cvToJSON renders a tuple as `{ type: "(tuple ...)", value: { FIELD: { type, value } } }`
 * — the fields sit one level down under `.value`, keyed by their on-wire Clarity
 * name. Reading them off the top-level object silently yields `undefined` for
 * every field, which is how #611 turned real APR/cycle data into zeros.
 */
function tupleFields(
  raw: unknown
): Record<string, { value?: unknown } | undefined> | null {
  if (!raw || typeof raw !== "object") return null;
  const inner = (raw as { value?: unknown }).value;
  if (!inner || typeof inner !== "object") return null;
  return inner as Record<string, { value?: unknown } | undefined>;
}

/**
 * Read a uint field out of a tuple field map. Returns null and records the key
 * in `missing` when absent or non-numeric, so a decode miss surfaces as a
 * warning instead of a plausible-looking zero.
 */
function tupleUint(
  fields: Record<string, { value?: unknown } | undefined> | null,
  key: string,
  missing: string[]
): number | null {
  const raw = fields?.[key]?.value;
  if (raw === undefined || raw === null) {
    missing.push(key);
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    missing.push(key);
    return null;
  }
  return num;
}

/**
 * Unwrap a `cvToJSON` optional. `(some u123)` renders as
 * `{ type: "(optional uint)", value: { type: "uint", value: "123" } }` and
 * `none` as a null/undefined `.value`, so the payload needs one extra hop.
 */
function optionalUint(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const inner = (raw as { value?: unknown }).value;
  if (inner === undefined || inner === null) return null;
  // `some` wraps the payload in another {type, value} envelope.
  const scalar =
    typeof inner === "object" ? (inner as { value?: unknown }).value : inner;
  if (scalar === undefined || scalar === null) return null;
  const num = Number(scalar);
  return Number.isFinite(num) ? num : null;
}

/**
 * Call a read-only function on the dual-stacking contract and return a JSON-friendly value.
 */
async function callDualStackingReadOnly(
  functionName: string,
  args: ClarityValue[]
): Promise<unknown> {
  const hiro = getHiroApi(NETWORK);
  const result = await hiro.callReadOnlyFunction(
    DUAL_STACKING_CONTRACT_ID,
    functionName,
    args,
    DUAL_STACKING_ADDRESS
  );
  if (!result.okay) {
    throw new Error(
      `Read-only call ${functionName} failed: ${result.cause ?? "unknown error"}`
    );
  }
  if (!result.result) {
    return null;
  }
  const hex = result.result.startsWith("0x")
    ? result.result.slice(2)
    : result.result;
  const cv = deserializeCV(Buffer.from(hex, "hex"));
  return cvToJSON(cv);
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerDualStackingTools(server: McpServer): void {
  // ==========================================================================
  // dual_stacking_status
  // ==========================================================================

  server.registerTool(
    "dual_stacking_status",
    {
      description: `ENDED PROGRAM: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10). Do not enroll.

Returns the end-of-program record (end block, docs, successor) and the last cycle id
recorded by the contract, for looking up past rewards with dual_stacking_get_rewards.
For BTC yield today see Bitcoin Staking (PoX-5): list_stacking_signers, stack_stx.

Note: the contract is on mainnet only.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonResponse({ program: PROGRAM_ENDED, network: NETWORK });
        }

        const overviewRaw = await callDualStackingReadOnly("current-overview-data", []);
        const missing: string[] = [];
        const lastCycleId = tupleUint(tupleFields(overviewRaw), "cycle-id", missing);
        if (missing.length > 0) {
          throw new Error(
            `current-overview-data: could not decode tuple field(s): ${missing.join(", ")}`
          );
        }

        return createJsonResponse({
          program: PROGRAM_ENDED,
          lastCycleId,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // dual_stacking_get_rewards
  // ==========================================================================

  server.registerTool(
    "dual_stacking_get_rewards",
    {
      description: `HISTORICAL: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10).

Get earned sBTC rewards for a past Dual Stacking cycle.

Returns the reward amount in satoshis and BTC for a given cycle and address.
The rollback parameter lets you look up rewards from a specific snapshot offset
within the cycle (default 0 = most recent).

Note: Dual Stacking is only available on mainnet.`,
      inputSchema: z.object({
        cycle: z.number().describe("Cycle number to query rewards for"),
        address: z
          .string()
          .optional()
          .describe("Address to query rewards for. Uses configured wallet if not provided."),
        rollback: z
          .number()
          .optional()
          .default(0)
          .describe("Snapshot rollback offset within the cycle (default 0)"),
      }),
    },
    async ({ cycle, address, rollback }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Dual Stacking is only available on mainnet",
            network: NETWORK,
          });
        }

        const resolvedAddress = address || (await getWalletAddress());
        const rollbackValue = rollback ?? 0;

        const rewardRaw = await callDualStackingReadOnly(
          "reward-amount-for-cycle-and-address",
          [
            uintCV(BigInt(cycle)),
            uintCV(BigInt(rollbackValue)),
            principalCV(resolvedAddress),
          ]
        );

        // Contract returns `(optional uint)` — `none` means no reward recorded
        // for this cycle/address, which is distinct from a zero reward.
        const rewardSats = optionalUint(rewardRaw);
        const rewardBtc = rewardSats === null ? null : rewardSats / 100_000_000;

        return createJsonResponse({
          address: resolvedAddress,
          cycle,
          rollback: rollbackValue,
          rewardSats,
          rewardBtc,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // dual_stacking_enroll / dual_stacking_opt_out — closed
  // ==========================================================================

  // Kept registered so an agent that still calls them is told why, the same way
  // the retired news_* tools redirect. They never sign or send.
  server.registerTool(
    "dual_stacking_enroll",
    {
      description: `ENDED PROGRAM: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10). Enrollment is closed; this tool sends nothing and only returns that notice. For BTC yield see Bitcoin Staking (PoX-5): list_stacking_signers, stack_stx.`,
      inputSchema: z.object({}),
    },
    async () => createErrorResponse(programEndedError("enroll"))
  );

  server.registerTool(
    "dual_stacking_opt_out",
    {
      description: `ENDED PROGRAM: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10). There is nothing to opt out of; this tool sends nothing and only returns that notice.`,
      inputSchema: z.object({}),
    },
    async () => createErrorResponse(programEndedError("opt-out"))
  );
}
