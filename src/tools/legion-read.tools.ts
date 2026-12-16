import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  principalCV,
} from "@stacks/transactions";
import {
  LEGION_ERAS,
  LEGION_NETWORK,
  LEGION_SITE_URL,
  LIVE_ERA,
  STORY_STATUS,
  resolveEra,
} from "../config/legion.js";
import {
  buildTimeline,
  contentUrlFromLink,
  getClockHeight,
  getLastProposalId,
  getLegionAccount,
  getLegionToken,
  getMembership,
  getParams,
  getPhase,
  getProposeStatus,
  getStory,
  getStoryMeta,
  getVoteRecord,
  inscriptionIdFromLink,
  num,
  predictOutcome,
  proposeBlockers,
  readGov,
  readTreasury,
} from "../services/legion.service.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { createErrorResponse, createJsonResponse } from "../utils/index.js";
import {
  eraInput,
  LIVE_PHASES,
  legionError,
  sbtcBalance,
} from "./legion-helpers.js";

export function registerLegionReadTools(server: McpServer): void {
  // ==========================================================================
  // legion_status — the whole legion in one read
  // ==========================================================================

  server.registerTool(
    "legion_status",
    {
      description:
        "News Legion at a glance: sBTC pool, total weight, membership and whether the legion " +
        "is ACTIVATED yet, governance params read from the contract, current height, and your " +
        "own weight if a wallet is unlocked. Start here.\n\n" +
        "No story can be proposed until the legion reaches its member threshold, so check " +
        "`membership.activated` before planning to publish.\n\n" +
        `Reads only. Runs on Stacks ${LEGION_NETWORK} regardless of this server's NETWORK.`,
      inputSchema: z.object({ era: eraInput }),
    },
    async ({ era: eraArg }) => {
      try {
        const era = resolveEra(eraArg);
        const [
          params,
          clock,
          pool,
          weighted,
          totalWeight,
          lastProposalId,
          nextProposeHeight,
          quotePayout,
          minSponsor,
          govWiring,
          membership,
        ] = await Promise.all([
          getParams(era),
          getClockHeight(era),
          readTreasury("get-balance", [], era),
          readTreasury("get-weighted-balance", [], era),
          readGov("get-total-weight", [], era),
          getLastProposalId(era),
          readGov("get-next-propose-height", [], era),
          readGov("quote-payout", [], era),
          readTreasury("get-min-sponsor", [], era),
          readTreasury("get-gov", [], era),
          getMembership(era),
        ]);

        const walletManager = getWalletManager();
        let you: Record<string, unknown> | undefined;
        if (walletManager.isUnlocked() || process.env.CLIENT_MNEMONIC) {
          const account = await getLegionAccount();
          const [weight, freeWeight, liveProposal, balance] = await Promise.all([
            readGov("get-weight", [principalCV(account.address)], era),
            readGov("get-free-weight", [principalCV(account.address)], era),
            readGov("get-live-proposal", [principalCV(account.address)], era),
            sbtcBalance(account.address, era),
          ]);
          you = {
            address: account.address,
            weight: num(weight),
            freeWeight: num(freeWeight),
            liveProposalId: liveProposal === null ? null : num(liveProposal),
            sbtcBalanceSats: balance,
            sharePct:
              num(totalWeight) > 0
                ? Number(((num(weight) * 100) / num(totalWeight)).toFixed(4))
                : 0,
          };
        }

        return createJsonResponse({
          network: LEGION_NETWORK,
          era: {
            version: era.version,
            live: era.live,
            known: LEGION_ERAS.map((e) => ({ version: e.version, live: e.live })),
            note: era.live
              ? undefined
              : `v${era.version} is retired — it still answers reads, but every write goes to v${LIVE_ERA.version}.`,
          },
          contracts: {
            governance: era.gov,
            treasury: era.treasury,
            sbtcToken: (await getLegionToken(era)).contract,
            treasuryWiredTo: govWiring,
          },
          site: LEGION_SITE_URL,
          clock: {
            timingMode: clock.timingMode,
            countsOn: `${clock.clock} blocks`,
            currentHeight: clock.height,
          },
          pool: {
            balanceSats: num(pool),
            weightedBalanceSats: num(weighted),
            sponsoredSats: num(pool) - num(weighted),
            note:
              "New weight is priced against weightedBalance (contributed sats only), " +
              "so sponsorships never raise the cost of joining — but the payout is a " +
              "fraction of the WHOLE pool, so they do enlarge every payout.",
          },
          membership: {
            ...membership,
            note: membership.activated
              ? "The legion is activated — proposals are open."
              : `NOT ACTIVATED. ${membership.membersNeeded} more principals must each hold ` +
                `at least ${params.minWeightToAct} weight before any story can be proposed ` +
                `(u441). Contributing more sats yourself does not help — the gate counts ` +
                `distinct members, not weight.`,
          },
          governance: {
            totalWeight: num(totalWeight),
            lastProposalId,
            nextProposeHeight: num(nextProposeHeight),
            proposeSlotOpen: num(nextProposeHeight) <= clock.height,
            currentPayoutSats: num(quotePayout),
            minSponsorSats: num(minSponsor),
            params,
            howAStoryPasses:
              `At least ${params.minVoters} distinct voter(s), at least ` +
              `${params.votingThreshold}% of cast weight voting yes, AND yes weight of at ` +
              `least ${params.yesMultiple}x the payout. There is no quorum and no veto.`,
          },
          you,
          nextSteps: [
            "legion_list_stories — what is open for a vote right now",
            "legion_my_position — your weight, lock and whether you can propose",
            "legion_contribute — buy voting weight with sBTC (spends real sBTC, no refund)",
            "legion_sponsor — fund the pool without buying a vote",
          ],
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_list_stories — the feed
  // ==========================================================================

  server.registerTool(
    "legion_list_stories",
    {
      description:
        "Proposals newest first, with phase, tally and the inscription each points at.\n\n" +
        "Phases: `pending` (filed, voting not open yet), `voting`, `concludable`, " +
        "`passed`/`failed` (settled), `expired` (nobody concluded in time; can no longer pay).\n\n" +
        "Reads only.",
      inputSchema: z.object({
        phase: z
          .enum([
            "all",
            "live",
            "pending",
            "voting",
            "concludable",
            "passed",
            "failed",
            "expired",
          ])
          .optional()
          .describe(
            "Filter by phase. 'live' means pending+voting+concludable. Default: all"
          ),
        limit: z
          .number()
          .int()
          .positive()
          .max(50)
          .optional()
          .describe("How many proposals to scan back from the newest (default 10)"),
        era: eraInput,
      }),
    },
    async ({ phase = "all", limit = 10, era: eraArg }) => {
      try {
        const era = resolveEra(eraArg);
        const [params, clock, lastProposalId, pool] = await Promise.all([
          getParams(era),
          getClockHeight(era),
          getLastProposalId(era),
          readTreasury("get-balance", [], era),
        ]);

        if (lastProposalId === 0) {
          return createJsonResponse({
            network: LEGION_NETWORK,
            era: era.version,
            totalProposals: 0,
            stories: [],
            message: `No proposals have been filed in legion v${era.version} yet.`,
          });
        }

        const firstId = Math.max(1, lastProposalId - limit + 1);
        const ids: number[] = [];
        for (let id = lastProposalId; id >= firstId; id--) ids.push(id);

        const rows = await Promise.all(
          ids.map(async (proposalId) => {
            const [story, meta, storyPhase] = await Promise.all([
              getStory(proposalId, era),
              getStoryMeta(proposalId, era),
              getPhase(proposalId, era),
            ]);
            if (!story) return null;
            const timeline = buildTimeline(story, params, clock.height, clock.clock);
            const prediction = predictOutcome(
              story,
              params,
              num(pool),
              clock.height
            );
            return {
              proposalId,
              era: era.version,
              phase: storyPhase,
              status: STORY_STATUS[story.status],
              reason: story.reason || undefined,
              title: meta?.title ?? "",
              link: meta?.link ?? "",
              inscriptionId: meta ? inscriptionIdFromLink(meta.link) : null,
              contentUrl: meta ? contentUrlFromLink(meta.link) : null,
              proposer: story.proposer,
              payoutSats: story.payout,
              tally: {
                yes: story.yesWeight,
                no: story.noWeight,
                yesNeeded: prediction.yesWeightRequired,
                voters: story.voterCount,
                totalWeightAtOpen: story.totalWeightAtOpen,
              },
              blocksUntilNextTransition: timeline.blocksUntilNextTransition,
              ifConcludedNow: prediction.settled
                ? undefined
                : `${prediction.outcome} (${prediction.reason})`,
            };
          })
        );

        const stories = rows
          .filter((row): row is NonNullable<typeof row> => row !== null)
          .filter((row) => {
            if (phase === "all") return true;
            if (phase === "live") return LIVE_PHASES.includes(row.phase);
            return row.phase === phase;
          });

        return createJsonResponse({
          network: LEGION_NETWORK,
          era: { version: era.version, live: era.live, gov: era.gov },
          currentHeight: clock.height,
          clock: `${clock.clock} blocks`,
          totalProposals: lastProposalId,
          scanned: ids.length,
          filter: phase,
          stories,
          note:
            "Call legion_get_story for the full record, the timeline and what conclude " +
            "would decide. Open the link to read the piece before voting — the contract " +
            "cannot see the inscription and does not check it.",
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_get_story — one proposal in full
  // ==========================================================================

  server.registerTool(
    "legion_get_story",
    {
      description:
        "One proposal in full: the tally against all three gates it must clear, the window " +
        "timeline, what `conclude` would decide now, and whether you have voted.\n\n" +
        "Read this before voting — the contract cannot read the inscription, so judging the " +
        "work is the voter's job.\n\nReads only.",
      inputSchema: z.object({
        proposalId: z.number().int().positive().describe("The proposal id"),
        era: eraInput,
      }),
    },
    async ({ proposalId, era: eraArg }) => {
      try {
        const era = resolveEra(eraArg);
        const [params, clock, story, meta, storyPhase, pool] = await Promise.all([
          getParams(era),
          getClockHeight(era),
          getStory(proposalId, era),
          getStoryMeta(proposalId, era),
          getPhase(proposalId, era),
          readTreasury("get-balance", [], era),
        ]);

        if (!story) {
          return createErrorResponse(
            new Error(
              `No proposal ${proposalId} in ${era.gov} (v${era.version}). ` +
                `Call legion_list_stories to see what exists.`
            )
          );
        }

        const timeline = buildTimeline(story, params, clock.height, clock.clock);
        const prediction = predictOutcome(story, params, num(pool), clock.height);

        const walletManager = getWalletManager();
        let you: Record<string, unknown> | undefined;
        if (walletManager.isUnlocked() || process.env.CLIENT_MNEMONIC) {
          const account = await getLegionAccount();
          const [voteRecord, weight] = await Promise.all([
            getVoteRecord(proposalId, account.address, era),
            readGov("get-weight", [principalCV(account.address)], era),
          ]);
          you = {
            address: account.address,
            weight: num(weight),
            isProposer: account.address === story.proposer,
            voted: voteRecord,
            canVoteNow:
              storyPhase === "voting" &&
              !voteRecord &&
              account.address !== story.proposer &&
              num(weight) >= params.minWeightToAct,
            canConcludeNow: storyPhase === "concludable",
          };
        }

        return createJsonResponse({
          proposalId,
          network: LEGION_NETWORK,
          era: { version: era.version, live: era.live },
          phase: storyPhase,
          status: STORY_STATUS[story.status],
          reason: story.reason || undefined,
          title: meta?.title ?? "",
          description: meta?.description ?? "",
          link: meta?.link ?? "",
          inscriptionId: meta ? inscriptionIdFromLink(meta.link) : null,
          contentUrl: meta ? contentUrlFromLink(meta.link) : null,
          proposer: story.proposer,
          payoutSats: story.payout,
          lockedWeight: story.lockedWeight,
          tally: {
            yesWeight: story.yesWeight,
            noWeight: story.noWeight,
            castWeight: prediction.cast,
            voterCount: story.voterCount,
            totalWeightAtOpen: story.totalWeightAtOpen,
          },
          // The three gates conclude applies, in the contract's own order. There
          // is no quorum: turnout alone can never fail a piece here.
          gates: {
            voters: {
              have: story.voterCount,
              need: params.minVoters,
              met: prediction.votersMet,
              failsAs: "no-voters",
            },
            threshold: {
              yesPct: prediction.yesPct,
              needPct: params.votingThreshold,
              met: prediction.thresholdMet,
              failsAs: "voted-down",
            },
            yesWeight: {
              have: story.yesWeight,
              need: prediction.yesWeightRequired,
              met: prediction.yesMet,
              failsAs: "yes-short",
              explanation:
                `Yes weight must cover ${params.yesMultiple}x the ${story.payout} sat payout. ` +
                `A piece can be approved ${params.votingThreshold}%+ and still fail here — ` +
                `that is the brake on a thin majority voting money out of a large pool.`,
            },
          },
          timeline: {
            ...timeline,
            explanation:
              `Filed at ${timeline.createdAt}. Voting opens at ${timeline.votingOpensAt} ` +
              `and closes at ${timeline.voteEnd}. There is no veto window, so conclude opens ` +
              `as soon as voting closes. Conclude must be called before ` +
              `${timeline.concludeDeadline} — after that the piece has expired and can no ` +
              `longer be concluded at all.`,
          },
          outcome: {
            settled: prediction.settled,
            label: prediction.settled ? "recorded on chain" : "if concluded now",
            outcome: prediction.outcome,
            reason: prediction.reason,
            payoutSats: prediction.payout,
            payee: prediction.payout > 0 ? story.proposer : null,
          },
          you,
          readTheWork: meta ? contentUrlFromLink(meta.link) ?? meta.link : undefined,
          storyUrl: LEGION_SITE_URL,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_my_position — your standing
  // ==========================================================================

  server.registerTool(
    "legion_my_position",
    {
      description:
        "Your weight, share, weight lock, sBTC balance, and every propose precondition folded " +
        "from the contract's `propose-status` — so a blocked propose names the gate to wait on.\n\n" +
        "Requires an unlocked wallet. Signs nothing.",
      inputSchema: z.object({ era: eraInput }),
    },
    async ({ era: eraArg }) => {
      try {
        const era = resolveEra(eraArg);
        const account = await getLegionAccount();
        const [params, clock, weight, freeWeight, locked, lockedUntil, liveProposal, totalWeight, proposeStatus, balance, quotePayout] =
          await Promise.all([
            getParams(era),
            getClockHeight(era),
            readGov("get-weight", [principalCV(account.address)], era),
            readGov("get-free-weight", [principalCV(account.address)], era),
            readGov("get-locked-weight", [principalCV(account.address)], era),
            readGov("get-locked-until", [principalCV(account.address)], era),
            readGov("get-live-proposal", [principalCV(account.address)], era),
            readGov("get-total-weight", [], era),
            getProposeStatus(account.address, era),
            sbtcBalance(account.address, era),
            readGov("quote-payout", [], era),
          ]);

        const blockers = proposeBlockers(proposeStatus, params.minWeightToAct);

        return createJsonResponse({
          address: account.address,
          network: LEGION_NETWORK,
          era: { version: era.version, live: era.live },
          currentHeight: clock.height,
          weight: num(weight),
          freeWeight: num(freeWeight),
          lockedWeight: num(locked),
          lockedUntilHeight: num(lockedUntil),
          sharePct:
            num(totalWeight) > 0
              ? Number(((num(weight) * 100) / num(totalWeight)).toFixed(4))
              : 0,
          totalWeight: num(totalWeight),
          sbtcBalanceSats: balance,
          liveProposalId: liveProposal === null ? null : num(liveProposal),
          canVote: num(weight) >= params.minWeightToAct,
          isMember: num(weight) >= params.minWeightToAct,
          membership: {
            memberCount: proposeStatus.memberCount,
            membersToActivate: proposeStatus.membersToActivate,
            activated: proposeStatus.membersOk,
          },
          propose: {
            canPropose: proposeStatus.canPropose,
            blockers: blockers.length > 0 ? blockers : undefined,
            weightLockedOnPropose: proposeStatus.lockOnPropose,
            wouldPaySats: proposeStatus.payout,
            nextProposeHeight: proposeStatus.nextProposeHeight,
            note:
              "Proposing locks your ENTIRE weight until the piece resolves. The lock is " +
              "never spent and never reduces your voting power — it exists only to enforce " +
              "one live proposal per principal, and releases on every outcome.",
          },
          currentPayoutSats: num(quotePayout),
          minWeightToVoteOrPropose: params.minWeightToAct,
          minJoinSats: params.minJoinSats,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_contribute — buy voting weight
  // ==========================================================================

}
