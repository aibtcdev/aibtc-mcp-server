/**
 * At Stake legion tools — the two side DAOs at aibtc.com/legions.
 *
 * Each side of the El Salvador market has a legion, and VOTING WEIGHT IS THE
 * SHARE BALANCE, read live out of the market at the moment of every call. So a
 * legion's electorate is exactly the set of people exposed to the claim it
 * argues: the yes legion is bonded holders, the no legion is idle holders. You
 * join by minting shares, not by registering.
 *
 * Lifecycle: propose → (2-block delay) → vote for 30 blocks → conclude inside a
 * 12-block window. A proposal nobody concludes in that window EXPIRES and pays
 * nobody, permanently. There is no veto: voting no while the window is open is
 * the only way to stop a proposal.
 *
 * A passing proposal pays 3,000 shares of its own side out of the legion vault
 * while the market still trades. Once the market resolves the vault can no
 * longer move shares, so a pass becomes an sBTC CREDIT instead, claimable after
 * someone calls `atstake_legion_redeem_vault`.
 *
 * Weight is liquid and cannot be locked, so `conclude` re-reads the proposer's
 * balance: buy in, propose, sell, get paid does not work — it settles
 * "not-holding" and pays nothing.
 *
 * NOT THE SAME TOOLS AS `legion_*`. Those govern `aibtc-news-gov`, where weight
 * is bought with sBTC contributions and a proposal names a Bitcoin ordinal.
 * These govern the El Salvador market's two sides. Same word, different
 * contracts, different way of getting a vote.
 */

import { z } from "zod";
import { getExplorerTxUrl } from "../config/networks.js";
import { createErrorResponse } from "../utils/index.js";
import {
  AT_STAKE_NETWORK,
  SBTC_CONTRACT,
  type AtStakeSide,
} from "../config/at-stake.js";
import {
  explainAbort,
} from "../services/at-stake.service.js";

export const SBTC_FT = SBTC_CONTRACT as `${string}.${string}`;

export const SIDE_ARG = z
  .enum(["yes", "no", "bonded", "idle"])
  .describe(
    'Which legion: "yes"/"bonded" argues the coins entered a PoX-5 bond, ' +
      '"no"/"idle" argues they did not.'
  );

/**
 * The shape of `aibtc.com/api/legions`, narrowed to the fields these tools
 * surface. Declared rather than inferred so an upstream rename shows up as a
 * type error here instead of as `undefined` in a rendered answer.
 */
export interface LegionsBoard {
  tip: number;
  market: unknown;
  sides?: Record<string, LegionsBoardSide | undefined>;
}

export interface LegionsBoardSide {
  contract: string;
  argues: string;
  shareLabel: string;
  vault: number;
  winsLeft: number;
  votable: number;
  summary: unknown;
  members?: unknown[];
  proposals?: LegionsBoardProposal[];
}

export interface LegionsBoardProposal {
  proposalId: number;
  phase: string;
  title: string;
  description: string;
  link: string;
  proposer: string;
  proposerWeightNow: number;
  payout: number;
  reason: string;
  voteEnd: number;
  yesWeight: number;
  noWeight: number;
  voterCount: number;
  yesVoterCount: number;
  votes?: unknown[];
}

export function explorerUrl(txid: string): string {
  return getExplorerTxUrl(txid, AT_STAKE_NETWORK);
}

export function legionError(error: unknown) {
  return createErrorResponse(explainAbort(error));
}

/** Split a legion contract id for `callContract`. */
export function parts(side: AtStakeSide): [string, string] {
  return side.legion.split(".") as [string, string];
}

/**
 * Reject a string the contract would reject, before it costs gas.
 *
 * Clarity `string-ascii` is bytes, not code points, and an em dash or a curly
 * quote pasted from a draft is neither ASCII nor silently dropped: the whole
 * call aborts. Saying which character and where beats reading `u421`.
 */
export function assertAscii(field: string, value: string, max: number): void {
  if (value.length === 0) {
    throw new Error(`The ${field} cannot be empty.`);
  }
  if (value.length > max) {
    throw new Error(
      `The ${field} is ${value.length} characters, over the contract's ${max}-character limit.`
    );
  }
  const bad = [...value].find((ch) => ch.charCodeAt(0) > 127);
  if (bad) {
    throw new Error(
      `The ${field} contains a non-ASCII character (${JSON.stringify(bad)} at index ` +
        `${[...value].indexOf(bad)}). Clarity string-ascii rejects it — em dashes and ` +
        `curly quotes are the usual culprits.`
    );
  }
}

