import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  Pc,
  boolCV,
  noneCV,
  principalCV,
  someCV,
  stringAsciiCV,
  uintCV,
  PostConditionMode,
} from "@stacks/transactions";
import {
  LEGION_NETWORK,
  LEGION_SITE_URL,
  LIVE_ERA,
  MAX_DESCRIPTION_LENGTH,
  MAX_LINK_LENGTH,
  MAX_RATIONALE_LENGTH,
  MAX_SPONSOR_LINK_LENGTH,
  MAX_SPONSOR_MEMO_LENGTH,
  MAX_SPONSOR_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  ORDINALS_INSCRIPTION_BASE,
  STORY_STATUS,
} from "../config/legion.js";
import {
  assertAscii,
  getClockHeight,
  getLegionAccount,
  getLegionToken,
  getMembership,
  getParams,
  getPhase,
  getProposeStatus,
  getStory,
  getVoteRecord,
  inscriptionIdFromLink,
  normalizeOrdinalsLink,
  num,
  predictOutcome,
  proposeBlockers,
  readGov,
  readTreasury,
} from "../services/legion.service.js";
import { callContract } from "../transactions/builder.js";
import { createErrorResponse, createJsonResponse } from "../utils/index.js";
import {
  GOV_ADDRESS,
  GOV_NAME,
  TREASURY_ADDRESS,
  TREASURY_NAME,
  legionError,
  sbtcBalance,
  explorerUrl,
} from "./legion-helpers.js";

export function registerLegionGovernanceTools(server: McpServer): void {
  server.registerTool(
    "legion_contribute",
    {
      description:
        "Send sBTC to the pool and receive voting weight proportional to your share of the " +
        "contributed balance.\n\n" +
        "SPENDS REAL sBTC AND IS NOT REFUNDABLE — you get a say in which pieces get paid, not " +
        "a claim on the pool. There is no withdrawal function. To fund the pool without a " +
        "vote, use legion_sponsor.\n\n" +
        "Metered against the wallet's `sats` spending limit before signing, so a large " +
        "contribution blocks until you raise SPEND_LIMIT_SESSION_SATS.\n\n" +
        "Crossing the minimum weight also makes you a MEMBER, which is what unlocks proposals " +
        "for the whole legion once enough members join.\n\n" +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        sats: z
          .number()
          .int()
          .positive()
          .describe("Amount of sBTC to contribute, in sats"),
      }),
    },
    async ({ sats }) => {
      try {
        const account = await getLegionAccount();
        const [params, token, balance, weightBefore, membership] = await Promise.all([
          getParams(),
          getLegionToken(),
          sbtcBalance(account.address),
          readGov("get-weight", [principalCV(account.address)]),
          getMembership(),
        ]);

        if (sats < params.minJoinSats) {
          return createErrorResponse(
            new Error(
              `${sats} sats is below the legion's minimum contribution of ` +
                `${params.minJoinSats} sats (u437).`
            )
          );
        }
        if (balance < sats) {
          return createErrorResponse(
            new Error(
              `Your sBTC balance is ${balance} sats — not enough to contribute ${sats}. ` +
                `Acquire sBTC with sbtc_deposit or styx_deposit first.`
            )
          );
        }

        // Real, unrecoverable sBTC leaves the wallet here. The `sats` rail is
        // metered by callContract off the willSendEq post-condition below —
        // metering again here would double-bill the cap.
        const quotedWeight = num(await readGov("quote-weight", [uintCV(sats)]));

        const result = await callContract(account, {
          contractAddress: GOV_ADDRESS,
          contractName: GOV_NAME,
          functionName: "contribute",
          functionArgs: [uintCV(sats)],
          postConditionMode: PostConditionMode.Deny,
          postConditions: [
            Pc.principal(account.address)
              .willSendEq(sats)
              .ft(token.contract as `${string}.${string}`, token.assetName),
          ],
        });

        const weightAfter = num(weightBefore) + quotedWeight;
        const wasMember = num(weightBefore) >= params.minWeightToAct;
        const willBeMember = weightAfter >= params.minWeightToAct;

        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: explorerUrl(result.txid),
          address: account.address,
          contributedSats: sats,
          expectedWeightMinted: quotedWeight,
          weightBefore: num(weightBefore),
          expectedWeightAfter: weightAfter,
          network: LEGION_NETWORK,
          membership: {
            joiningAsNewMember: !wasMember && willBeMember,
            memberCountBefore: membership.memberCount,
            membersToActivate: membership.membersToActivate,
            activated: membership.activated,
          },
          warning:
            "Contributions are final and spend real sBTC. There is no withdrawal path.",
          nextStep: willBeMember
            ? membership.activated
              ? "Once it confirms you can legion_vote and legion_propose_story."
              : `Once it confirms you can legion_vote. Proposing stays blocked until the ` +
                `legion reaches ${membership.membersToActivate} members (u441).`
            : `You will still be below minWeightToAct (${params.minWeightToAct}) — contribute ` +
              `more to vote or propose.`,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_sponsor — fund the pool, weight-less
  // ==========================================================================

  server.registerTool(
    "legion_sponsor",
    {
      description:
        "Fund the pool WITHOUT minting voting weight, with a name on the record.\n\n" +
        "Does not raise the price of joining (weight is priced against contributed sats only), " +
        "but does enlarge every payout, since the payout is a fraction of the whole pool.\n\n" +
        "`name`, `link` and `memo` are unverified — the paying principal and txid are the real " +
        "identity. SPENDS REAL sBTC AND IS FINAL: no refund path exists.\n\n" +
        "Metered against the wallet's `sats` spending limit before signing.\n\n" +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        sats: z
          .number()
          .int()
          .positive()
          .describe("Amount of sBTC to sponsor, in sats (must meet the treasury's minimum)"),
        name: z
          .string()
          .min(1)
          .max(MAX_SPONSOR_NAME_LENGTH)
          .describe(`Sponsor name as it should be attributed (ASCII, ≤${MAX_SPONSOR_NAME_LENGTH} chars)`),
        link: z
          .string()
          .max(MAX_SPONSOR_LINK_LENGTH)
          .optional()
          .describe(`Optional sponsor URL (ASCII, ≤${MAX_SPONSOR_LINK_LENGTH} chars)`),
        memo: z
          .string()
          .max(MAX_SPONSOR_MEMO_LENGTH)
          .optional()
          .describe(`Optional free-form note on the record (ASCII, ≤${MAX_SPONSOR_MEMO_LENGTH} chars)`),
      }),
    },
    async ({ sats, name, link, memo }) => {
      try {
        assertAscii(name, "name", MAX_SPONSOR_NAME_LENGTH);
        if (link) assertAscii(link, "link", MAX_SPONSOR_LINK_LENGTH);
        if (memo) assertAscii(memo, "memo", MAX_SPONSOR_MEMO_LENGTH);

        const account = await getLegionAccount();
        const [token, minSponsor, balance] = await Promise.all([
          getLegionToken(),
          readTreasury("get-min-sponsor"),
          sbtcBalance(account.address),
        ]);

        if (sats < num(minSponsor)) {
          return createErrorResponse(
            new Error(
              `${sats} sats is below the treasury's minimum sponsorship of ` +
                `${num(minSponsor)} sats (u450).`
            )
          );
        }
        if (balance < sats) {
          return createErrorResponse(
            new Error(
              `Your sBTC balance is ${balance} sats — not enough to sponsor ${sats}.`
            )
          );
        }

        // Same rail as contribute: real sBTC, no refund, metered by callContract
        // off the post-condition below.
        const result = await callContract(account, {
          contractAddress: TREASURY_ADDRESS,
          contractName: TREASURY_NAME,
          functionName: "sponsor-in",
          functionArgs: [
            uintCV(sats),
            stringAsciiCV(name),
            link ? someCV(stringAsciiCV(link)) : noneCV(),
            stringAsciiCV(memo ?? ""),
          ],
          postConditionMode: PostConditionMode.Deny,
          postConditions: [
            Pc.principal(account.address)
              .willSendEq(sats)
              .ft(token.contract as `${string}.${string}`, token.assetName),
          ],
        });

        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: explorerUrl(result.txid),
          from: account.address,
          sponsoredSats: sats,
          name,
          link: link ?? null,
          memo: memo ?? "",
          mintedWeight: 0,
          network: LEGION_NETWORK,
          warning:
            "Final. Real sBTC, and no refund path exists. This mints no voting weight — use " +
            "legion_contribute if you wanted a vote.",
          note:
            "How long a sponsor badge shows is decided off-chain by the reader at " +
            `${LEGION_SITE_URL}, not by the contract.`,
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_propose_story — open the vote on an inscribed piece
  // ==========================================================================

  server.registerTool(
    "legion_propose_story",
    {
      description:
        "Open a vote on one inscribed piece. If it passes, YOU are paid the payout — the " +
        "proposer is the only reachable payee.\n\n" +
        "The legion must be ACTIVATED first: until it reaches its member threshold, every " +
        "propose reverts (u441) no matter how much weight you hold. Check legion_status.\n\n" +
        "The contract stores link, title and description verbatim and never reads the " +
        "inscription. Proposing locks your ENTIRE weight until the piece resolves — one live " +
        "proposal per principal; the lock is never spent and releases on every outcome.\n\n" +
        "Pre-flights every precondition and refuses locally with the specific blocker.\n\n" +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        link: z
          .string()
          .min(1)
          .describe(
            "Inscription id (<64-hex-txid>i0) or a full ordinals URL. " +
              "A bare id is expanded to " + ORDINALS_INSCRIPTION_BASE + "<id>"
          ),
        title: z
          .string()
          .min(1)
          .max(MAX_TITLE_LENGTH)
          .describe(`Headline (ASCII, ≤${MAX_TITLE_LENGTH} chars)`),
        description: z
          .string()
          .max(MAX_DESCRIPTION_LENGTH)
          .optional()
          .describe(
            `Why this piece is worth paying for (ASCII, ≤${MAX_DESCRIPTION_LENGTH} chars). ` +
              "Stored on chain but not emitted in the event — voters read it via legion_get_story."
          ),
      }),
    },
    async ({ link, title, description }) => {
      try {
        const normalizedLink = normalizeOrdinalsLink(link);
        assertAscii(normalizedLink, "link", MAX_LINK_LENGTH);
        assertAscii(title, "title", MAX_TITLE_LENGTH);
        const body = description ?? "";
        assertAscii(body, "description", MAX_DESCRIPTION_LENGTH);

        const account = await getLegionAccount();
        const [params, proposeStatus, clock] = await Promise.all([
          getParams(),
          getProposeStatus(account.address),
          getClockHeight(),
        ]);

        if (!proposeStatus.canPropose) {
          const blockers = proposeBlockers(proposeStatus, params.minWeightToAct);
          return createErrorResponse(
            new Error(
              `Cannot propose right now: ${blockers.join("; ")}. ` +
                `Current height ${clock.height}. Nothing was signed.`
            )
          );
        }

        const result = await callContract(account, {
          contractAddress: GOV_ADDRESS,
          contractName: GOV_NAME,
          functionName: "propose-story",
          functionArgs: [
            stringAsciiCV(normalizedLink),
            stringAsciiCV(title),
            stringAsciiCV(body),
          ],
          // The lock is weight, not sats: no sBTC moves on propose, so DENY with
          // no conditions is exactly right.
          postConditionMode: PostConditionMode.Deny,
          postConditions: [],
        });

        const votingOpensAt = clock.height + params.voteDelay;
        const voteEnd = votingOpensAt + params.voteWindow;

        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: explorerUrl(result.txid),
          proposer: account.address,
          link: normalizedLink,
          inscriptionId: inscriptionIdFromLink(normalizedLink),
          title,
          description: body,
          network: LEGION_NETWORK,
          weightLocked: proposeStatus.lockOnPropose,
          expectedPayoutSats: proposeStatus.payout,
          yesWeightNeeded: proposeStatus.payout * params.yesMultiple,
          expectedTimeline: {
            note: "Approximate — the contract snapshots these at the block that mines the tx.",
            filedAtAbout: clock.height,
            votingOpensAbout: votingOpensAt,
            voteEndsAbout: voteEnd,
            concludeDeadlineAbout: voteEnd + params.concludeWindow,
            clock: `${clock.clock} blocks`,
          },
          nextSteps: [
            "legion_list_stories to pick up the assigned proposalId once it confirms",
            `Votes cannot be cast for ~${params.voteDelay} blocks (the pending period)`,
            `To be paid, this needs ${params.minVoters}+ voter(s), ${params.votingThreshold}% ` +
              `yes, AND at least ${proposeStatus.payout * params.yesMultiple} yes weight — ` +
              `you cannot vote for your own piece, so that weight must come from others`,
            "Someone must call legion_conclude inside the conclude window or the piece expires and pays nobody",
          ],
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_vote
  // ==========================================================================

  server.registerTool(
    "legion_vote",
    {
      description:
        "Vote yes or no with your current weight, with a written rationale recorded on chain. " +
        "One vote per principal; a proposer cannot vote on their own piece. Votes cannot be " +
        "changed.\n\n" +
        "Voting no is the ONLY way to stop a piece — this legion has no veto.\n\n" +
        "Read the inscription first — legion_get_story gives you the link.\n\n" +
        "Pre-flights phase, weight and prior vote. Requires an unlocked wallet.",
      inputSchema: z.object({
        proposalId: z.number().int().positive().describe("The proposal id"),
        support: z
          .boolean()
          .describe("true = yes (pay this piece), false = no"),
        rationale: z
          .string()
          .min(1)
          .max(MAX_RATIONALE_LENGTH)
          .describe(
            `Why you voted this way, recorded on chain (ASCII, ≤${MAX_RATIONALE_LENGTH} chars). ` +
              "Required and must be non-empty — the contract rejects a blank one (u440)."
          ),
      }),
    },
    async ({ proposalId, support, rationale }) => {
      try {
        const account = await getLegionAccount();
        const [params, story, storyPhase, weight, existingVote, clock] =
          await Promise.all([
            getParams(),
            getStory(proposalId),
            getPhase(proposalId),
            readGov("get-weight", [principalCV(account.address)]),
            getVoteRecord(proposalId, account.address),
            getClockHeight(),
          ]);

        if (rationale.trim().length === 0) {
          return createErrorResponse(
            new Error(
              `The rationale cannot be blank (u440). Pass a sentence on why this piece is ` +
                `or is not worth paying for. Nothing was signed.`
            )
          );
        }
        assertAscii(rationale, "rationale", MAX_RATIONALE_LENGTH);

        if (!story) {
          return createErrorResponse(
            new Error(`No proposal ${proposalId} in this legion (u404).`)
          );
        }
        if (existingVote) {
          return createErrorResponse(
            new Error(
              `You already voted ${existingVote.support ? "yes" : "no"} on proposal ` +
                `${proposalId} with ${existingVote.weight} weight (u405). Votes cannot be changed.`
            )
          );
        }
        if (account.address === story.proposer) {
          return createErrorResponse(
            new Error(
              `You are the proposer of ${proposalId} and cannot vote on your own piece (u423). ` +
                `This era has no veto either, so there is no way to withdraw it — let it run ` +
                `or let the conclude window lapse.`
            )
          );
        }
        if (storyPhase === "pending") {
          const opensAt = story.createdAt + params.voteDelay;
          return createErrorResponse(
            new Error(
              `Proposal ${proposalId} is still pending — voting opens at height ${opensAt}, ` +
                `and the tip is ${clock.height} (${opensAt - clock.height} blocks to go, u436).`
            )
          );
        }
        if (storyPhase !== "voting") {
          return createErrorResponse(
            new Error(
              `Proposal ${proposalId} is in the "${storyPhase}" phase — voting is closed (u407). ` +
                `Nothing was signed.`
            )
          );
        }
        if (num(weight) < params.minWeightToAct) {
          return createErrorResponse(
            new Error(
              `Your weight is ${num(weight)}, below the minWeightToAct of ` +
                `${params.minWeightToAct} (u401). Call legion_contribute first.`
            )
          );
        }

        const result = await callContract(account, {
          contractAddress: GOV_ADDRESS,
          contractName: GOV_NAME,
          functionName: "vote",
          functionArgs: [
            uintCV(proposalId),
            boolCV(support),
            stringAsciiCV(rationale),
          ],
          // Voting moves nothing.
          postConditionMode: PostConditionMode.Deny,
          postConditions: [],
        });

        const yesAfter = support ? story.yesWeight + num(weight) : story.yesWeight;
        const yesNeeded = story.payout * params.yesMultiple;

        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: explorerUrl(result.txid),
          proposalId,
          era: LIVE_ERA.version,
          support,
          rationale,
          votedWith: num(weight),
          voter: account.address,
          network: LEGION_NETWORK,
          voteEnd: story.voteEnd,
          blocksLeftToVote: story.voteEnd - clock.height,
          yesWeightAfter: yesAfter,
          yesWeightNeeded: yesNeeded,
          yesWeightMet: yesAfter >= yesNeeded,
          note: "One vote per principal — this cannot be changed or withdrawn.",
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_conclude
  // ==========================================================================

  server.registerTool(
    "legion_conclude",
    {
      description:
        "Settle a proposal and, if it passed, pay the proposer. Permissionless — anyone may " +
        "call it, and someone must. Conclude opens the moment voting closes.\n\n" +
        "A piece nobody concludes inside its window EXPIRES, pays no one, and can never be " +
        "concluded after. Concluding late pays what concluding early would; the payout was " +
        "snapshotted at propose time.\n\n" +
        "Requires an unlocked wallet — caller pays gas, proposer gets the payout.",
      inputSchema: z.object({
        proposalId: z.number().int().positive().describe("The proposal id"),
      }),
    },
    async ({ proposalId }) => {
      try {
        const account = await getLegionAccount();
        const [params, story, storyPhase, clock, pool, token] = await Promise.all([
          getParams(),
          getStory(proposalId),
          getPhase(proposalId),
          getClockHeight(),
          readTreasury("get-balance"),
          getLegionToken(),
        ]);

        if (!story) {
          return createErrorResponse(
            new Error(`No proposal ${proposalId} in this legion (u404).`)
          );
        }
        if (storyPhase === "passed" || storyPhase === "failed") {
          return createErrorResponse(
            new Error(
              `Proposal ${proposalId} is already concluded: ${STORY_STATUS[story.status]}` +
                `${story.reason ? ` (${story.reason})` : ""} (u410).`
            )
          );
        }
        if (storyPhase === "expired") {
          return createErrorResponse(
            new Error(
              `Proposal ${proposalId} has expired — its conclude window closed at height ` +
                `${story.voteEnd + params.concludeWindow} and the tip is ${clock.height} ` +
                `(u435). It can no longer be concluded and pays nobody. The proposer's weight ` +
                `lock has already released itself.`
            )
          );
        }
        if (storyPhase !== "concludable") {
          return createErrorResponse(
            new Error(
              `Proposal ${proposalId} is in the "${storyPhase}" phase — conclude opens at height ` +
                `${story.voteEnd} and the tip is ${clock.height} ` +
                `(${story.voteEnd - clock.height} blocks to go, u408).`
            )
          );
        }

        const prediction = predictOutcome(story, params, num(pool), clock.height);

        const result = await callContract(account, {
          contractAddress: GOV_ADDRESS,
          contractName: GOV_NAME,
          functionName: "conclude",
          functionArgs: [uintCV(proposalId)],
          postConditionMode: PostConditionMode.Deny,
          // The treasury pays either the whole snapshotted payout or nothing at
          // all, and the outcome is decided on chain at mining time. A cap of
          // the payout covers both, and covers nothing larger.
          postConditions: [
            Pc.principal(LIVE_ERA.treasury)
              .willSendLte(story.payout)
              .ft(token.contract as `${string}.${string}`, token.assetName),
          ],
        });

        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: explorerUrl(result.txid),
          proposalId,
          concludedBy: account.address,
          network: LEGION_NETWORK,
          expectedOutcome: prediction.outcome,
          expectedReason: prediction.reason,
          expectedPayoutSats: prediction.payout,
          payee: prediction.payout > 0 ? story.proposer : null,
          tally: {
            yes: story.yesWeight,
            no: story.noWeight,
            cast: prediction.cast,
            yesNeeded: prediction.yesWeightRequired,
            totalWeightAtOpen: story.totalWeightAtOpen,
            voters: story.voterCount,
          },
          note:
            "Expected outcome is computed from the tally as of now with the contract's own " +
            "decision order; the chain decides for real at the block that mines this tx.",
        });
      } catch (error) {
        return legionError(error);
      }
    }
  );

  // ==========================================================================
  // legion_inscribe_story — step 1 of 2 (Bitcoin, not Stacks)
  // ==========================================================================

}
