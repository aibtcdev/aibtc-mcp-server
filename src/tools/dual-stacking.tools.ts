import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  uintCV,
  principalCV,
  noneCV,
  someCV,
  PostConditionMode,
  type ClarityValue,
  deserializeCV,
  cvToJSON,
} from "@stacks/transactions";
import { getAccount, getWalletAddress, NETWORK } from "../services/x402.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { callContract } from "../transactions/builder.js";
import { getExplorerTxUrl } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";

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
    "Dual Stacking has ended. Contract reads below describe the ended program and past cycles only; enrolling earns nothing and costs a fee.",
} as const;

/** Refusal for the write tools; `force` is an explicit override for cleanup. */
function programEndedError(action: "enroll" | "opt-out"): Error {
  return new Error(
    `Dual Stacking has ended (Bitcoin block ${PROGRAM_ENDED.endedAtBurnHeight}, ${PROGRAM_ENDED.endedOn}); ` +
      `${action} pays a transaction fee for a program that no longer pays rewards, so it was not sent. ` +
      `See ${PROGRAM_ENDED.docs}. For BTC yield today see ${PROGRAM_ENDED.successorDocs}. ` +
      `Pass force: true only if you have a specific reason to call the ended contract.`
  );
}

/** APR fields are fixed-point, scaled by 1e6 (500000 => 0.5%). */
const APR_DIVISOR = 1_000_000;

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

Reads the ended Dual Stacking contract: enrollment flags, the historical APR range,
minimum amount and the last cycle data. The response carries \`program.ended: true\`;
none of these figures are a live yield. For BTC yield today see Bitcoin Staking (PoX-5).

Note: Dual Stacking is only available on mainnet.`,
      inputSchema: z.object({
        address: z
          .string()
          .optional()
          .describe("Address to check. Uses configured wallet if not provided."),
      }),
    },
    async ({ address }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonResponse({
            error: "Dual Stacking is only available on mainnet",
            network: NETWORK,
          });
        }

        const resolvedAddress = address || (await getWalletAddress());

        // Use allSettled, not all: `is-enrolled-this-cycle` fails contract-side
        // on mainnet with RuntimeCheck(AtBlockUnavailable) (it reads historical
        // block state Hiro has pruned). With Promise.all a single failing read
        // sinks the whole response, hiding the other 4 useful fields. Recover
        // per-call and surface a `warnings` array instead. (#554)
        const warnings: string[] = [];
        const settled = await Promise.allSettled([
          callDualStackingReadOnly("is-enrolled-this-cycle", [principalCV(resolvedAddress)]),
          callDualStackingReadOnly("is-enrolled-in-next-cycle", [principalCV(resolvedAddress)]),
          callDualStackingReadOnly("get-minimum-enrollment-amount", []),
          callDualStackingReadOnly("get-apr-data", []),
          callDualStackingReadOnly("current-overview-data", []),
        ]);
        const readNames = [
          "is-enrolled-this-cycle",
          "is-enrolled-in-next-cycle",
          "get-minimum-enrollment-amount",
          "get-apr-data",
          "current-overview-data",
        ] as const;
        const values = settled.map((r, i) => {
          if (r.status === "fulfilled") return r.value;
          warnings.push(
            `${readNames[i]}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`
          );
          return null;
        });
        const [
          enrolledThisCycleRaw,
          enrolledNextCycleRaw,
          minimumAmountRaw,
          aprDataRaw,
          cycleOverviewRaw,
        ] = values;

        // Parse APR data — tuple {MAX_APR: uint, MIN_APR: uint, MULTIPLIER: uint}.
        // Keys are the uppercase on-wire Clarity names, not the camelCase output
        // names. A field that fails to decode stays null and is named in
        // `warnings` — a zero here reads as "0% APR, don't enroll" (#611).
        let apr: {
          minApr: number | null;
          maxApr: number | null;
          multiplier: number | null;
          unit: string;
          note: string;
        } | null = null;
        if (aprDataRaw) {
          const missing: string[] = [];
          const fields = tupleFields(aprDataRaw);
          const minApr = tupleUint(fields, "MIN_APR", missing);
          const maxApr = tupleUint(fields, "MAX_APR", missing);
          const multiplier = tupleUint(fields, "MULTIPLIER", missing);
          if (missing.length > 0) {
            warnings.push(
              `get-apr-data: could not decode tuple field(s): ${missing.join(", ")}`
            );
          }
          apr = {
            minApr: minApr === null ? null : minApr / APR_DIVISOR,
            maxApr: maxApr === null ? null : maxApr / APR_DIVISOR,
            multiplier,
            unit: "%",
            note: `Multiplier up to ${multiplier ?? 10}x with stacked STX`,
          };
        }

        // Parse cycle overview — tuple {cycle-id, snapshot-index, snapshots-per-cycle}
        let cycleOverview: {
          currentCycleId: number | null;
          snapshotIndex: number | null;
          snapshotsPerCycle: number | null;
        } | null = null;
        if (cycleOverviewRaw) {
          const missing: string[] = [];
          const fields = tupleFields(cycleOverviewRaw);
          cycleOverview = {
            currentCycleId: tupleUint(fields, "cycle-id", missing),
            snapshotIndex: tupleUint(fields, "snapshot-index", missing),
            snapshotsPerCycle: tupleUint(fields, "snapshots-per-cycle", missing),
          };
          if (missing.length > 0) {
            warnings.push(
              `current-overview-data: could not decode tuple field(s): ${missing.join(", ")}`
            );
          }
        }

        // Parse minimum enrollment amount (plain uint — one {type, value} level)
        let minimumEnrollmentSats: number | null = null;
        if (minimumAmountRaw !== null && minimumAmountRaw !== undefined) {
          const raw = (minimumAmountRaw as { value?: unknown }).value;
          const num = Number(raw);
          if (raw === undefined || raw === null || !Number.isFinite(num)) {
            warnings.push(
              "get-minimum-enrollment-amount: could not decode uint result"
            );
          } else {
            minimumEnrollmentSats = num;
          }
        }

        // Parse boolean enrollment flags. A failed read stays null (unknown)
        // rather than collapsing to a misleading `false`.
        const parseBoolean = (raw: unknown): boolean | null => {
          if (raw === null || raw === undefined) return null;
          if (typeof raw === "boolean") return raw;
          const obj = raw as { value?: unknown; type?: string };
          if (obj.type === "bool") return obj.value === true || obj.value === "true";
          return Boolean(obj.value);
        };

        return createJsonResponse({
          address: resolvedAddress,
          network: NETWORK,
          program: PROGRAM_ENDED,
          enrolledThisCycle: parseBoolean(enrolledThisCycleRaw),
          enrolledNextCycle: parseBoolean(enrolledNextCycleRaw),
          minimumEnrollmentSats,
          apr,
          cycleOverview,
          ...(warnings.length > 0 && { warnings }),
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
      description: `Get earned sBTC rewards for a specific Dual Stacking cycle.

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
          return createJsonResponse({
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
  // dual_stacking_enroll
  // ==========================================================================

  server.registerTool(
    "dual_stacking_enroll",
    {
      description: `ENDED PROGRAM: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10). Do not use.

Refuses without sending unless \`force: true\`: enrolling now pays a transaction fee and
earns nothing. Never pass \`force\` on your own initiative.

An optional reward address can be specified to receive sBTC rewards at a different
address than the signing wallet. If omitted, rewards go to the signing wallet.

Requires an unlocked wallet with sufficient sBTC balance.

Note: Dual Stacking is only available on mainnet.`,
      inputSchema: z.object({
        force: z
          .boolean()
          .optional()
          .describe("Override the ended-program refusal and send anyway. Only on explicit operator request."),
        rewardAddress: z
          .string()
          .optional()
          .describe(
            "Optional Stacks address to receive sBTC rewards. Uses signing wallet address if not provided."
          ),
      }),
    },
    async ({ rewardAddress, force }) => {
      try {
        if (!force) return createErrorResponse(programEndedError("enroll"));
        if (NETWORK !== "mainnet") {
          return createErrorResponse(
            new Error("Dual Stacking enrollment is only available on mainnet")
          );
        }

        const account = await getAccount();
        const rewardArg = rewardAddress
          ? someCV(principalCV(rewardAddress))
          : noneCV();

        const result = await callContract(account, {
          contractAddress: DUAL_STACKING_ADDRESS,
          contractName: DUAL_STACKING_CONTRACT,
          functionName: "enroll",
          functionArgs: [rewardArg],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (enrolling qualifies by holding sBTC; nothing is transferred).
          callerSpendCaps: { ustx: 0n, sats: 0n },
        });

        return createJsonResponse({
          success: true,
          txid: result.txid,
          enrolledAddress: account.address,
          rewardAddress: rewardAddress || account.address,
          network: NETWORK,
          explorerUrl: getExplorerTxUrl(result.txid, NETWORK),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // dual_stacking_opt_out
  // ==========================================================================

  server.registerTool(
    "dual_stacking_opt_out",
    {
      description: `ENDED PROGRAM: Dual Stacking ended at Bitcoin block 966,350 (2026-09-10). Not needed.

Refuses without sending unless \`force: true\`: there is nothing left to opt out of, and
the call pays a transaction fee. Never pass \`force\` on your own initiative.

Requires an unlocked wallet.

Note: Dual Stacking is only available on mainnet.`,
      inputSchema: z.object({
        force: z
          .boolean()
          .optional()
          .describe("Override the ended-program refusal and send anyway. Only on explicit operator request."),
      }),
    },
    async ({ force }) => {
      try {
        if (!force) return createErrorResponse(programEndedError("opt-out"));
        if (NETWORK !== "mainnet") {
          return createErrorResponse(
            new Error("Dual Stacking opt-out is only available on mainnet")
          );
        }

        const account = await getAccount();

        const result = await callContract(account, {
          contractAddress: DUAL_STACKING_ADDRESS,
          contractName: DUAL_STACKING_CONTRACT,
          functionName: "opt-out",
          functionArgs: [],
          postConditionMode: PostConditionMode.Allow,
          callerSpendCaps: { ustx: 0n, sats: 0n },
        });

        return createJsonResponse({
          success: true,
          txid: result.txid,
          address: account.address,
          network: NETWORK,
          explorerUrl: getExplorerTxUrl(result.txid, NETWORK),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
