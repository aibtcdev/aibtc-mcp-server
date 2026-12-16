import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import {
  AT_STAKE_API,
  AT_STAKE_NETWORK,
  LEGIONS_SITE_URL,
  resolveSide,
} from "../config/at-stake.js";
import {
  getAtStakeAccount,
  getBurnHeight,
  getLegionParams,
  getMarket,
  getPhase,
  getPosition,
  getProposal,
  getProposalMeta,
  getProposeStatus,
  getSettlement,
  isTradeable,
  predictOutcome,
  readContract,
  num,
} from "../services/at-stake.service.js";
import {
  SIDE_ARG,
  type LegionsBoard,
  legionError,
} from "./at-stake-legion-helpers.js";
import { timedFetch } from "../utils/http.js";
import { stacksAddressSchema } from "../utils/stacks-address.js";

export function registerAtStakeLegionReadTools(server: McpServer): void {
  // ==========================================================================
  // atstake_legion_status
  // ==========================================================================

  server.registerTool(
    "atstake_legion_status",
    {
      description:
        "Where a legion stands and whether you can act in it right now: your weight, " +
        "the vault, the rules, and every gate between you and a proposal.\n\n" +
        "Voting weight IS your share balance on that side, read live from the market. " +
        "Below the minimum you can neither propose nor vote; buy weight by minting " +
        "shares with atstake_mint_complete_set.\n\n" +
        "Read-only. Defaults to the unlocked wallet, which requires one; pass an address " +
        "to read anyone without unlocking.",
      inputSchema: z.object({
        side: SIDE_ARG,
        address: stacksAddressSchema
          .optional()
          .describe("Whose eligibility to report. Defaults to the unlocked wallet."),
      }),
    },
    async ({ side, address }) => {
      try {
        const chosen = resolveSide(side);
        const who = address ?? (await getAtStakeAccount()).address;
        const [params, status, settlement, market, burnHeight, position] =
          await Promise.all([
            getLegionParams(chosen),
            getProposeStatus(chosen, who),
            getSettlement(chosen),
            getMarket(),
            getBurnHeight(),
            getPosition(who),
          ]);
        const lastId = num(
          await readContract(chosen.legion, "get-last-proposal-id")
        );

        const blockers: string[] = [];
        if (!status.eligible)
          blockers.push(
            `weight ${status.weight} is under the ${params.minPosition}-share minimum`
          );
        if (!status.marketTradeable)
          blockers.push("the market has closed, so this legion takes no new proposals");
        if (!status.noLiveProposal)
          blockers.push("you already have a live proposal");
        if (!status.cooledDown)
          blockers.push(
            `proposer cooldown until burn height ${status.proposerNextHeight} ` +
              `(${status.proposerNextHeight - burnHeight} blocks)`
          );
        if (!status.slotOpen)
          blockers.push(
            `the legion's global propose slot opens at burn height ` +
              `${status.nextProposeHeight}`
          );
        if (!status.potOk)
          blockers.push("the vault cannot cover its credits plus another payout");

        return createJsonResponse({
          legion: chosen.legion,
          side: chosen.argues,
          shareLabel: chosen.label,
          argues:
            chosen.argues === "yes"
              ? "El Salvador's reserve Bitcoin DID enter a PoX-5 bond before the close height"
              : "El Salvador's reserve Bitcoin did NOT enter a PoX-5 bond before the close height",
          site: LEGIONS_SITE_URL,
          network: AT_STAKE_NETWORK,
          burnHeight,
          you: {
            address: who,
            weight: status.weight,
            sharesHeld: position[chosen.positionKey],
            eligible: status.eligible,
            canPropose: status.canPropose,
            blockers,
          },
          vault: {
            shares: status.vault,
            payoutPerWin: status.payout,
            winsLeft: status.winsLeft,
            votableWeight: status.votable,
          },
          rules: params,
          timing:
            `propose, then voting opens ${params.voteDelay} blocks later and runs for ` +
            `${params.voteWindow}; conclude inside the ${params.concludeWindow} blocks ` +
            `after that or the proposal expires and pays nobody`,
          market: {
            status: market.statusLabel,
            tradeable: isTradeable(market, burnHeight),
            closeHeight: market.closeHeight,
          },
          settlement: {
            ...settlement,
            note: settlement.redeemed
              ? "The vault has been redeemed; credits are claimable with atstake_legion_claim_credit."
              : settlement.totalCredits > 0
                ? "Credits are outstanding. After the market resolves, someone must call atstake_legion_redeem_vault before they can be claimed."
                : "No credits outstanding — passes are still being paid in shares.",
          },
          lastProposalId: lastId,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // atstake_legion_list_proposals
  // ==========================================================================

  server.registerTool(
    "atstake_legion_list_proposals",
    {
      description:
        "Every proposal in both legions, with tallies, rationales and the member roll, " +
        "from the aggregated read the legions site itself renders.\n\n" +
        "This is the cheap way to see the whole board at once: what has been argued on " +
        "each side, who voted and why, and which proposals are still live. Per-proposal " +
        "detail and the conclude forecast come from atstake_legion_get_proposal, which " +
        "reads the chain directly.\n\n" +
        "Read-only, no wallet needed.",
      inputSchema: z.object({
        side: z
          .enum(["yes", "no", "bonded", "idle", "both"])
          .optional()
          .default("both")
          .describe("Which legion to list. Defaults to both."),
        phase: z
          .string()
          .optional()
          .describe(
            'Only proposals in this phase: "voting", "concludable", "passed", ' +
              '"failed", "expired", "pending".'
          ),
      }),
    },
    async ({ side, phase }) => {
      try {
        const response = await timedFetch(AT_STAKE_API);
        if (!response.ok) {
          throw new Error(
            `Legions API error (${response.status}): ${await response.text()}`
          );
        }
        const board = (await response.json()) as LegionsBoard;
        const wanted =
          side === undefined || side === "both"
            ? (["yes", "no"] as const)
            : ([resolveSide(side).argues] as const);

        const legions = wanted.map((key) => {
          const sideBoard = board.sides?.[key];
          const proposals = (sideBoard?.proposals ?? []).filter(
            (p) => !phase || p.phase === phase
          );
          return {
            side: key,
            contract: sideBoard?.contract,
            argues: sideBoard?.argues,
            shareLabel: sideBoard?.shareLabel,
            vault: sideBoard?.vault,
            winsLeft: sideBoard?.winsLeft,
            votableWeight: sideBoard?.votable,
            summary: sideBoard?.summary,
            memberCount: sideBoard?.members?.length ?? 0,
            members: sideBoard?.members,
            proposals: proposals.map((p) => ({
              proposalId: p.proposalId,
              phase: p.phase,
              title: p.title,
              description: p.description,
              link: p.link,
              proposer: p.proposer,
              proposerWeightNow: p.proposerWeightNow,
              payout: p.payout,
              reason: p.reason,
              voteEnd: p.voteEnd,
              tally: {
                yesWeight: p.yesWeight,
                noWeight: p.noWeight,
                voterCount: p.voterCount,
                yesVoterCount: p.yesVoterCount,
              },
              votes: p.votes,
            })),
          };
        });

        return createJsonResponse({
          source: AT_STAKE_API,
          site: LEGIONS_SITE_URL,
          network: AT_STAKE_NETWORK,
          burnHeight: board.tip,
          market: board.market,
          filter: { side: side ?? "both", phase: phase ?? "any" },
          legions,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // atstake_legion_get_proposal
  // ==========================================================================

  server.registerTool(
    "atstake_legion_get_proposal",
    {
      description:
        "One proposal in full: its claim, its link, the tally, its phase, and what " +
        "concluding it now would decide.\n\n" +
        "The predicted outcome runs the contract's own decision order over the tally as " +
        "it stands. The chain decides for real at the block that mines a conclude, so " +
        "this is a forecast, not a promise — but it is the forecast that tells you " +
        "whether a conclude is worth the gas.\n\n" +
        "Read-only, no wallet needed.",
      inputSchema: z.object({
        side: SIDE_ARG,
        proposal_id: z.number().int().positive().describe("The proposal id."),
      }),
    },
    async ({ side, proposal_id }) => {
      try {
        const chosen = resolveSide(side);
        const [proposal, meta, phase, params, status, burnHeight, market] =
          await Promise.all([
            getProposal(chosen, proposal_id),
            getProposalMeta(chosen, proposal_id),
            getPhase(chosen, proposal_id),
            getLegionParams(chosen),
            getSettlement(chosen),
            getBurnHeight(),
            getMarket(),
          ]);

        if (!proposal) {
          return createErrorResponse(
            new Error(
              `No proposal ${proposal_id} in the ${chosen.argues} legion (u404).`
            )
          );
        }

        const [proposerPosition, proposeStatus] = await Promise.all([
          getPosition(proposal.proposer),
          getProposeStatus(chosen, proposal.proposer),
        ]);
        const cast = proposal.yesWeight + proposal.noWeight;
        const prediction = predictOutcome(
          proposal,
          params,
          proposerPosition[chosen.positionKey] >= params.minPosition,
          proposeStatus.vault,
          status.totalCredits,
          isTradeable(market, burnHeight)
        );

        return createJsonResponse({
          legion: chosen.legion,
          side: chosen.argues,
          proposalId: proposal_id,
          phase,
          title: meta?.title ?? "",
          description: meta?.description ?? "",
          link: meta?.link ?? "",
          proposer: proposal.proposer,
          proposerWeightNow: proposerPosition[chosen.positionKey],
          payout: proposal.payout,
          status: proposal.statusLabel,
          reason: proposal.reason,
          paidInShares: proposal.paidInShares,
          tally: {
            yesWeight: proposal.yesWeight,
            noWeight: proposal.noWeight,
            cast,
            yesPercent: cast > 0 ? Math.round((proposal.yesWeight * 100) / cast) : 0,
            thresholdPercent: params.votingThreshold,
            voterCount: proposal.voterCount,
            yesVoterCount: proposal.yesVoterCount,
            minVoters: params.minVoters,
            votableAtOpen: proposal.votableAtOpen,
          },
          timeline: {
            burnHeight,
            createdAt: proposal.createdAt,
            votingOpensAt: proposal.createdAt + params.voteDelay,
            voteEnd: proposal.voteEnd,
            concludeBy: proposal.voteEnd + params.concludeWindow,
          },
          ifConcludedNow:
            phase === "concludable"
              ? prediction
              : `Not concludable in phase "${phase}".`,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // atstake_legion_propose
  // ==========================================================================

}
