/**
 * AIBTC News Legion tools (mainnet `aibtc-news-gov`).
 *
 * Lifecycle: inscribe → reveal → propose → vote → conclude, plus contribute
 * (buys weight) and sponsor (does not). There is no veto in this era: voting no
 * while the window is open is the only way to stop a piece.
 *
 * EVERYTHING HERE MOVES REAL VALUE. The legion is on Stacks mainnet holding
 * real sBTC, and neither `contribute` nor `sponsor` has a withdrawal path, so
 * both meter against the wallet's `sats` spending rail before signing. That
 * metering happens inside `callContract`, which reads the exact sBTC
 * post-condition these calls already sign in DENY mode — so it must NOT be
 * repeated here, or every contribute would bill the rail twice.
 *
 * These tools pin their own network: `getLegionAccount()` re-derives the
 * unlocked wallet for the legion's chain, so a testnet-configured server still
 * signs against the mainnet contracts rather than quietly reading a chain the
 * legion does not live on. Inscription is the exception — it follows the global
 * NETWORK, because ordinals.com indexes Bitcoin mainnet only.
 *
 * Fund-moving calls sign in DENY mode with an exact post-condition.
 */

import { z } from "zod";
import {
  principalCV,
} from "@stacks/transactions";
import { getExplorerTxUrl } from "../config/networks.js";
import {
  LEGION_ERAS,
  LEGION_ERRORS,
  LEGION_NETWORK,
  LIVE_ERA,
  type LegionEra,
} from "../config/legion.js";
import {
  explainError,
  getLegionToken,
  num,
  readLegionContract,
} from "../services/legion.service.js";
import { MempoolApi } from "../services/mempool-api.js";
import { createErrorResponse } from "../utils/index.js";

// Writes always target the live era. A retired contract still answers reads,
// but proposing or voting into one would govern a deployment nothing watches.
export const [GOV_ADDRESS, GOV_NAME] = LIVE_ERA.gov.split(".");
export const [TREASURY_ADDRESS, TREASURY_NAME] = LIVE_ERA.treasury.split(".");

/** The `era` input shared by every read tool. */
export const eraInput = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    `Which legion deployment to read: ${LEGION_ERAS.map(
      (e) => `${e.version}${e.live ? " (live, default)" : " (retired)"}`
    ).join(", ")}. Proposal ids restart at 1 each era, so an id alone is ambiguous.`
  );

/** Markdown, so the inscription renders as a story rather than a wall of text. */
export const STORY_CONTENT_TYPE = "text/markdown;charset=utf-8";

/**
 * Bitcoin's standardness limit on a transaction is ~400 kB, and the inscription
 * body rides in the REVEAL witness. An oversized body therefore commits fine and
 * then strands the sats: the reveal is rejected by every node it reaches. Refuse
 * at the commit, with headroom for the script and control block.
 */
export const MAX_INSCRIPTION_BYTES = 390_000;

/** Large enough to be worth saying out loud before spending the fee on it. */
export const LARGE_INSCRIPTION_WARN_BYTES = 100_000;

/**
 * Phases that mean the piece is still moving, for the `live` list filter.
 * `pending` is a phase, not a stored status — a proposal is OPEN in storage
 * from the moment it is filed, but voting does not open until voteDelay
 * blocks later.
 */
export const LIVE_PHASES = ["pending", "voting", "concludable"];

/** Errors surface as sentences, with the contract's `uXXX` still attached. */
export function legionError(error: unknown) {
  return createErrorResponse(new Error(explainError(error, LEGION_ERRORS)));
}

/** An sBTC balance on the legion's chain, in sats. */
export async function sbtcBalance(
  address: string,
  era: LegionEra = LIVE_ERA
): Promise<number> {
  const token = await getLegionToken(era);
  return num(
    await readLegionContract(token.contract, "get-balance", [
      principalCV(address),
    ])
  );
}

/** The block explorer link for a legion transaction. */
export function explorerUrl(txid: string): string {
  return getExplorerTxUrl(txid, LEGION_NETWORK);
}

/** The markdown a title+body pair inscribes to. One definition, both steps. */
export function buildStoryMarkdown(title: string, body: string): string {
  return body.trimStart().startsWith("#") ? body : `# ${title}\n\n${body}`;
}

/**
 * Check the commit actually paid the reveal script we just derived.
 *
 * The reveal script is derived from the content, so one stray character between
 * commit and reveal yields a different address, an unspendable commit and lost
 * sats. Comparing against the commit's real output catches that — and a wrong
 * commitTxid, parent or revealAmount — before anything is signed.
 */
export async function assertCommitMatches(
  mempoolApi: MempoolApi,
  commitTxid: string,
  derivedRevealAddress: string | undefined,
  revealAmount: number
): Promise<void> {
  if (!derivedRevealAddress) {
    throw new Error("Could not derive a reveal address for this content.");
  }
  const tx = await mempoolApi.getTx(commitTxid);
  const output = tx.vout[0];
  if (!output) {
    throw new Error(`Commit ${commitTxid} has no output 0.`);
  }
  if (output.scriptpubkey_address !== derivedRevealAddress) {
    throw new Error(
      `This content does not match commit ${commitTxid}. It paid ` +
        `${output.scriptpubkey_address}, but this title/body derives ` +
        `${derivedRevealAddress}. Pass the exact title, body and parentInscriptionId ` +
        `used at commit. Nothing was broadcast.`
    );
  }
  if (output.value !== revealAmount) {
    throw new Error(
      `revealAmount ${revealAmount} does not match commit output 0, which holds ` +
        `${output.value} sats. Use ${output.value}. Nothing was broadcast.`
    );
  }
}

