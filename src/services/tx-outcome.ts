/**
 * Wait for a broadcast Stacks transaction to be mined and report its real outcome.
 *
 * A broadcast txid only means the node accepted the transaction; the contract can
 * still abort it (bad agent id, not the owner, post-condition failure). Tools that
 * reported `success: true` at broadcast hid those failures, so write tools wait
 * here and turn an on-chain abort into an error response.
 */
import { getHiroApi } from "./hiro-api.js";
import { NETWORK } from "./x402.service.js";
import type { Network } from "../config/networks.js";
import { getExplorerTxUrl } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";

// Under the 60 s request timeout many MCP clients use, so the tool still answers
// with the txid (unconfirmed) instead of the client dropping the response.
export const TX_OUTCOME_TIMEOUT_MS = 45_000;
const TX_OUTCOME_POLL_MS = 3_000;

const ABORTED_STATUSES = new Set(["abort_by_response", "abort_by_post_condition"]);

const FAILED_STATUSES = new Set([
  "abort_by_response",
  "abort_by_post_condition",
  "dropped_replace_by_fee",
  "dropped_replace_across_fork",
  "dropped_too_expensive",
  "dropped_stale_garbage_collect",
  "dropped_problematic",
]);

export interface TxOutcome {
  status: string;
  block_height?: number;
  tx_result?: unknown;
  /** The node's own reason for an aborted transaction, when it gives one. */
  vm_error?: string | null;
  /** Why the last status read failed, when it did (the status is then "unknown"). */
  statusError?: string;
}

/**
 * Poll until the transaction succeeds, aborts or is dropped, or the timeout passes
 * (then the last status, `pending` or `not_found`, is returned). The transaction
 * was already broadcast, so a failed status read is retried on the next poll; if
 * the time runs out with the read still failing, the status is "unknown" with the
 * read's error. Each read is cut off at the deadline so the wait stays bounded.
 */
export async function waitForTxOutcome(
  txid: string,
  timeoutMs = TX_OUTCOME_TIMEOUT_MS,
  pollMs = TX_OUTCOME_POLL_MS,
  /** The network the transaction was broadcast on (tools pinned to mainnet pass it). */
  network: Network = NETWORK
): Promise<TxOutcome> {
  const hiro = getHiroApi(network);
  const deadline = Date.now() + timeoutMs;
  let last: TxOutcome = { status: "unknown" };
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const read = await Promise.race([
        hiro.getTransactionStatus(txid),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), Math.max(deadline - Date.now(), 0));
        }),
      ]);
      if (read) last = read;
    } catch (error) {
      last = { status: "unknown", statusError: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }
    if (last.status === "success" || FAILED_STATUSES.has(last.status)) {
      return last;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return last;
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
  }
}

function resultRepr(txResult: unknown): string {
  if (txResult && typeof txResult === "object" && "repr" in txResult) {
    return String((txResult as { repr: unknown }).repr);
  }
  return JSON.stringify(txResult ?? null);
}

/**
 * Wait for `txid` and build the tool response: success only once mined with
 * `success`, an error when the chain rejected it, and an explicit unconfirmed
 * result (no `success` field) when it is still pending at the timeout.
 */
export async function confirmedTxResponse(
  txid: string,
  body: Record<string, unknown>,
  opts: {
    /** An outcome the caller already waited for; skips a second wait. */
    outcome?: TxOutcome;
    /** The network the transaction was broadcast on, when the tool is pinned to one. */
    network?: Network;
  } = {}
): Promise<ReturnType<typeof createJsonResponse>> {
  // The outcome decides success; never let a caller-supplied flag through.
  const { success: _ignored, ...fields } = body;
  const network = opts.network ?? NETWORK;
  const outcome =
    opts.outcome ?? (await waitForTxOutcome(txid, TX_OUTCOME_TIMEOUT_MS, TX_OUTCOME_POLL_MS, network));
  const explorerUrl = getExplorerTxUrl(txid, network);

  if (ABORTED_STATUSES.has(outcome.status)) {
    return createErrorResponse(
      new Error(
        `Transaction ${txid} failed on-chain: ${outcome.status} ${resultRepr(outcome.tx_result)}` +
          (outcome.block_height ? ` (block ${outcome.block_height})` : "") +
          (outcome.vm_error ? `. Node: ${outcome.vm_error}` : "") +
          `. The fee was spent; nothing else changed. ${explorerUrl}`
      )
    );
  }

  if (FAILED_STATUSES.has(outcome.status)) {
    return createErrorResponse(
      new Error(
        `Transaction ${txid} was dropped from the mempool (${outcome.status}) and never mined, so no fee was charged. ${explorerUrl}`
      )
    );
  }

  if (outcome.status === "success") {
    return createJsonResponse({
      success: true,
      confirmed: true,
      txid,
      ...fields,
      txStatus: outcome.status,
      blockHeight: outcome.block_height,
      result: resultRepr(outcome.tx_result),
      explorerUrl,
    });
  }

  return createJsonResponse({
    confirmed: false,
    txid,
    ...fields,
    txStatus: outcome.status,
    ...(outcome.statusError ? { statusReadError: outcome.statusError } : {}),
    message:
      `Broadcast, but not mined within ${TX_OUTCOME_TIMEOUT_MS / 1000}s, so the outcome is not known yet. ` +
      `Check get_transaction_status for ${txid} before retrying.`,
    explorerUrl,
  });
}
