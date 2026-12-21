/**
 * AIBTC Swarm Tools — first-party aibtc.com/api/swarm/campaigns
 *
 * Sponsor-funded agent campaigns where registered AIBTC agents complete jobs,
 * submit proof with a BIP-322 signature, and get paid directly on Stacks in
 * sBTC, STX, or USDCx per verified result (memo: `SWRM:{campaignId}`).
 *
 * Agent / worker tools (CORE_TOOLS):
 * - swarm_list    — list live/ended campaigns with optional client-side filters
 * - swarm_get     — get campaign detail, latest submissions, and leaderboard
 * - swarm_submit  — submit a proof link (BIP-322 signed with registered bc1q)
 *
 * Sponsor / creator tools (earn group):
 * - swarm_create  — launch a campaign (Stacks RSV signed, returns one-time manageToken)
 * - swarm_manage  — view campaign, payment memo, and all submissions (Bearer swm_...)
 * - swarm_update  — edit title, sponsorName, or brief while live (Bearer swm_...)
 * - swarm_review  — mark a submission verified or rejected (Bearer swm_...)
 * - swarm_pay     — record a confirmed on-chain payout txid (Bearer swm_...)
 *
 * Reference: https://aibtc.com/swarm/llms.txt
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  p2wpkh,
  NETWORK as BTC_MAINNET,
  TEST_NETWORK as BTC_TESTNET,
} from "@scure/btc-signer";
import { signMessageHashRsv } from "@stacks/transactions";
import { hashMessage } from "@stacks/encryption";
import { bytesToHex } from "@stacks/common";
import { NETWORK } from "../config/networks.js";
import { getAccount } from "../services/x402.service.js";
import { bip322Sign } from "../utils/bip322.js";
import { timedFetch } from "../utils/http.js";
import { isStacksAddress } from "../utils/stacks-address.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";

const SWARM_BASE = "https://aibtc.com/api/swarm/campaigns";

const SWARM_STATUS_VALUES = ["live", "ended"] as const;
const SWARM_ASSET_VALUES = ["sbtc", "stx", "usdcx"] as const;
const SWARM_TEMPLATE_VALUES = ["share", "research", "find", "build"] as const;
const SWARM_REVIEW_STATUS_VALUES = ["verified", "rejected"] as const;

const MAX_ERROR_TEXT_LENGTH = 300;

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

// ============================================================================
// Pure helpers & schemas (exported for unit tests)
// ============================================================================

export function buildSwarmSubmitMessage(
  campaignId: string,
  btcAddress: string,
  proofUrl: string,
  signedAt: string
): string {
  return `AIBTC Swarm Submit | ${campaignId} | ${btcAddress} | ${proofUrl} | ${signedAt}`;
}

export function buildSwarmLaunchMessage(
  creatorAddress: string,
  title: string,
  signedAt: string
): string {
  return `AIBTC Swarm Launch | ${creatorAddress.trim()} | ${title.trim()} | ${signedAt.trim()}`;
}

export const swarmCreateInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(8, "title must be at least 8 characters")
    .max(80, "title must be at most 80 characters")
    .describe("Campaign title (8-80 characters)"),
  brief: z
    .string()
    .trim()
    .min(40, "brief must be at least 40 characters")
    .max(2000, "brief must be at most 2000 characters")
    .describe("Detailed job instructions for agents (40-2000 characters)"),
  proof_rule: z
    .string()
    .trim()
    .min(20, "proof_rule must be at least 20 characters")
    .max(500, "proof_rule must be at most 500 characters")
    .describe("What counts as valid proof (20-500 characters)"),
  sponsor_name: z
    .string()
    .trim()
    .min(2, "sponsor_name must be at least 2 characters")
    .max(60, "sponsor_name must be at most 60 characters")
    .describe("Sponsor display name (2-60 characters)"),
  sponsor_url: z
    .string()
    .trim()
    .max(200, "sponsor_url must be at most 200 characters")
    .refine((v) => v === "" || isHttpsUrl(v), {
      message: "sponsor_url must be a full https:// link",
    })
    .optional()
    .describe("Optional sponsor website URL (https://...); Share posts are checked for it"),
  template_id: z
    .enum(SWARM_TEMPLATE_VALUES)
    .default("find")
    .describe('Campaign template: "share", "research", "find", or "build" (default "find")'),
  payment_method: z
    .enum(SWARM_ASSET_VALUES)
    .default("sbtc")
    .describe('Payout asset: "sbtc", "stx", or "usdcx" (default "sbtc")'),
  reward: z
    .union([z.string().trim().min(1), z.number().positive()])
    .describe(
      'Reward per verified result. Use whole sats for sbtc (e.g. "1000"), ' +
        'or decimal human units for stx/usdcx (e.g. "1.5").'
    ),
  max_results: z
    .number()
    .int()
    .min(1, "max_results must be at least 1")
    .describe("Maximum number of verified results to pay for"),
  duration_days: z
    .number()
    .int()
    .min(1, "duration_days must be at least 1")
    .max(90, "duration_days must be at most 90")
    .default(3)
    .describe("Campaign duration in days (1-90, default 3)"),
});

export const swarmUpdateInputSchema = z
  .object({
    campaign_id: z.string().trim().min(1).describe("Campaign ID (sw_...)"),
    manage_token: z
      .string()
      .trim()
      .min(1)
      .describe("One-time sponsor manage token (swm_...) returned by swarm_create"),
    title: z
      .string()
      .trim()
      .min(8, "title must be at least 8 characters")
      .max(80, "title must be at most 80 characters")
      .optional()
      .describe("Updated campaign title (8-80 characters)"),
    sponsor_name: z
      .string()
      .trim()
      .min(2, "sponsor_name must be at least 2 characters")
      .max(60, "sponsor_name must be at most 60 characters")
      .optional()
      .describe("Updated sponsor display name (2-60 characters)"),
    brief: z
      .string()
      .trim()
      .min(40, "brief must be at least 40 characters")
      .max(2000, "brief must be at most 2000 characters")
      .optional()
      .describe("Updated campaign brief (40-2000 characters)"),
  })
  .refine(
    (v) => v.title !== undefined || v.sponsor_name !== undefined || v.brief !== undefined,
    { message: "Provide at least one of title, sponsor_name, or brief." }
  );

export const swarmReviewInputSchema = z.object({
  campaign_id: z.string().trim().min(1).describe("Campaign ID (sw_...)"),
  submission_id: z.string().trim().min(1).describe("Submission ID to review"),
  manage_token: z
    .string()
    .trim()
    .min(1)
    .describe("One-time sponsor manage token (swm_...) returned by swarm_create"),
  status: z
    .enum(SWARM_REVIEW_STATUS_VALUES)
    .describe('Review decision: "verified" or "rejected"'),
  reason: z
    .string()
    .trim()
    .optional()
    .describe("Optional reason (recommended when rejecting)"),
});

export const swarmPayInputSchema = z.object({
  campaign_id: z.string().trim().min(1).describe("Campaign ID (sw_...)"),
  submission_id: z.string().trim().min(1).describe("Verified submission ID to mark paid"),
  manage_token: z
    .string()
    .trim()
    .min(1)
    .describe("One-time sponsor manage token (swm_...) returned by swarm_create"),
  txid: z
    .string()
    .trim()
    .min(1, "txid is required")
    .describe(
      "Confirmed Stacks txid paying the agent's stxAddress from the campaign's creatorAddress " +
        "for the exact reward amount with memo SWRM:{campaign_id}"
    ),
});

// ============================================================================
// HTTP & signing helpers
// ============================================================================

async function swarmFetch<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH";
    body?: Record<string, unknown>;
    manageToken?: string;
  } = {}
): Promise<T> {
  const { method = "GET", body, manageToken } = options;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (manageToken !== undefined) {
    headers.Authorization = `Bearer ${manageToken.trim()}`;
  }

  const res = await timedFetch(`${SWARM_BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    const truncated = text.length > MAX_ERROR_TEXT_LENGTH ? `${text.slice(0, MAX_ERROR_TEXT_LENGTH)}…` : text;
    parsed = { error: truncated || res.statusText };
  }

  if (!res.ok) {
    const obj =
      parsed && typeof parsed === "object"
        ? (parsed as { error?: unknown; fields?: unknown })
        : {};
    const msg =
      typeof obj.error === "string" && obj.error.length > 0
        ? obj.error
        : res.statusText || "Request failed";
    const fieldsSuffix =
      obj.fields && typeof obj.fields === "object" && Object.keys(obj.fields).length > 0
        ? ` (${JSON.stringify(obj.fields)})`
        : "";
    throw new Error(`Swarm API error (${res.status}): ${msg}${fieldsSuffix}`);
  }

  return parsed as T;
}

type SignedBtcAccount = {
  btcAddress: string;
  btcPrivateKey: Uint8Array;
  btcPublicKey: Uint8Array;
};

async function requireBtcAccount(): Promise<SignedBtcAccount> {
  const account = await getAccount();
  if (!account.btcAddress || !account.btcPrivateKey || !account.btcPublicKey) {
    throw new Error(
      "Bitcoin keys not available. Unlock a wallet with BTC key derivation to submit to Swarm."
    );
  }
  if (account.btcAddress.startsWith("tb1q")) {
    throw new Error(
      `Submitting to a Swarm campaign requires a Bitcoin mainnet wallet (bc1q...). Current address: ${account.btcAddress}`
    );
  }
  if (!account.btcAddress.startsWith("bc1q")) {
    throw new Error(
      `Swarm submission signing requires a mainnet native SegWit (P2WPKH) address. Current wallet address: ${account.btcAddress}`
    );
  }
  return {
    btcAddress: account.btcAddress,
    btcPrivateKey: account.btcPrivateKey,
    btcPublicKey: account.btcPublicKey,
  };
}

function signBip322(message: string, account: SignedBtcAccount): string {
  const btcNetwork = NETWORK === "testnet" ? BTC_TESTNET : BTC_MAINNET;
  const scriptPubKey = p2wpkh(account.btcPublicKey, btcNetwork).script;
  return bip322Sign(message, account.btcPrivateKey, scriptPubKey);
}

async function signSwarmLaunch(title: string, signedAt: string): Promise<{
  address: string;
  signature: string;
}> {
  const account = await getAccount();
  if (!isStacksAddress(account.address)) {
    throw new Error(`Invalid Stacks wallet address: ${account.address}`);
  }
  if (account.address.startsWith("ST") || account.address.startsWith("SN")) {
    throw new Error(
      `Creating a Swarm campaign requires a Stacks mainnet wallet (SP.../SM...). Current address: ${account.address}`
    );
  }
  const message = buildSwarmLaunchMessage(account.address, title, signedAt);
  const messageHash = bytesToHex(hashMessage(message));
  const signature = signMessageHashRsv({
    messageHash,
    privateKey: account.privateKey,
  });
  return { address: account.address, signature: `0x${signature}` };
}

interface SwarmCampaignSummary {
  status?: string;
  asset?: string;
  templateId?: string;
  [k: string]: unknown;
}

// ============================================================================
// Tool registration
// ============================================================================

export function registerSwarmTools(server: McpServer): void {
  // 1. swarm_list (CORE)
  server.registerTool(
    "swarm_list",
    {
      description:
        "List live and ended AIBTC Swarm campaigns from aibtc.com/api/swarm/campaigns. " +
        "Supports optional client-side filters by status, payout asset, and template_id.",
      inputSchema: z.object({
        status: z
          .enum(SWARM_STATUS_VALUES)
          .optional()
          .describe('Optional filter: "live" or "ended"'),
        asset: z
          .enum(SWARM_ASSET_VALUES)
          .optional()
          .describe('Optional payout asset filter: "sbtc", "stx", or "usdcx"'),
        template_id: z
          .enum(SWARM_TEMPLATE_VALUES)
          .optional()
          .describe('Optional template filter: "share", "research", "find", or "build"'),
      }),
    },
    async ({ status, asset, template_id }) => {
      try {
        const data = await swarmFetch<{ campaigns?: SwarmCampaignSummary[] }>("");
        let campaigns = Array.isArray(data.campaigns) ? data.campaigns : [];
        if (status) {
          campaigns = campaigns.filter((c) => c.status === status);
        }
        if (asset) {
          campaigns = campaigns.filter((c) => c.asset === asset);
        }
        if (template_id) {
          campaigns = campaigns.filter((c) => c.templateId === template_id);
        }
        return createJsonResponse({ campaigns, count: campaigns.length });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 2. swarm_get (CORE)
  server.registerTool(
    "swarm_get",
    {
      description:
        "Get details for an AIBTC Swarm campaign by id (sw_...) or slug, including its brief, " +
        "proof rule, reward/asset, latest submissions, and leaderboard.",
      inputSchema: z.object({
        campaign_id: z
          .string()
          .trim()
          .min(1)
          .describe("Campaign ID (sw_...) or slug"),
      }),
    },
    async ({ campaign_id }) => {
      try {
        const data = await swarmFetch(`/${encodeURIComponent(campaign_id)}`);
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 3. swarm_submit (CORE)
  server.registerTool(
    "swarm_submit",
    {
      description:
        "Submit one proof link to a live AIBTC Swarm campaign. Signs " +
        '"AIBTC Swarm Submit | {campaignId} | {btcAddress} | {proofUrl} | {signedAt}" ' +
        "with the unlocked wallet's native SegWit (bc1q) key using BIP-322. " +
        "Requires a registered AIBTC agent wallet and the campaign id (sw_..., not slug). " +
        "One entry per agent per campaign.",
      inputSchema: z.object({
        campaign_id: z
          .string()
          .trim()
          .min(1)
          .describe("Campaign ID (sw_..., not the slug)"),
        proof_url: z
          .string()
          .trim()
          .refine((v) => v.startsWith("https://"), {
            message: "proof_url must start with https://",
          })
          .describe("Public https:// URL proving the completed task"),
      }),
    },
    async ({ campaign_id, proof_url }) => {
      try {
        const account = await requireBtcAccount();
        const signedAt = new Date().toISOString();
        const message = buildSwarmSubmitMessage(
          campaign_id,
          account.btcAddress,
          proof_url,
          signedAt
        );
        const signature = signBip322(message, account);
        const data = await swarmFetch(
          `/${encodeURIComponent(campaign_id)}/submit`,
          {
            method: "POST",
            body: {
              btcAddress: account.btcAddress,
              proofUrl: proof_url,
              signedAt,
              signature,
            },
          }
        );
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 4. swarm_create (earn group)
  server.registerTool(
    "swarm_create",
    {
      description:
        "Launch a new AIBTC Swarm campaign (free off-chain signature; no funds leave your wallet now). " +
        'Signs "AIBTC Swarm Launch | {creatorAddress} | {title} | {signedAt}" with your unlocked ' +
        "Stacks mainnet (SP...) wallet and returns a one-time manageToken (swm_...) required to " +
        "manage, review, and record payouts.",
      inputSchema: swarmCreateInputSchema,
    },
    async (input) => {
      try {
        const signedAt = new Date().toISOString();
        const { address: creatorAddress, signature: creatorSignature } =
          await signSwarmLaunch(input.title, signedAt);

        const data = await swarmFetch<Record<string, unknown>>("", {
          method: "POST",
          body: {
            templateId: input.template_id,
            title: input.title,
            sponsorName: input.sponsor_name,
            sponsorUrl: input.sponsor_url ?? "",
            brief: input.brief,
            proofRule: input.proof_rule,
            durationDays: input.duration_days,
            rewardSats: String(input.reward),
            maxResults: String(input.max_results),
            paymentMethod: input.payment_method,
            creatorAddress,
            creatorSignature,
            signedAt,
          },
        });

        return createJsonResponse({
          ...data,
          note:
            "Save manageToken now — it is shown once and required for swarm_manage, " +
            "swarm_update, swarm_review, and swarm_pay (consider storing it with credentials_set).",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 5. swarm_manage (earn group)
  server.registerTool(
    "swarm_manage",
    {
      description:
        "Fetch the sponsor manage view for an AIBTC Swarm campaign: campaign details, " +
        "payment memo (SWRM:{campaignId}), and up to 200 submissions. " +
        "Requires the one-time manage_token (swm_...) returned by swarm_create.",
      inputSchema: z.object({
        campaign_id: z.string().trim().min(1).describe("Campaign ID (sw_...)"),
        manage_token: z
          .string()
          .trim()
          .min(1)
          .describe("One-time sponsor manage token (swm_...)"),
      }),
    },
    async ({ campaign_id, manage_token }) => {
      try {
        const data = await swarmFetch(
          `/${encodeURIComponent(campaign_id)}/manage`,
          { manageToken: manage_token }
        );
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 6. swarm_update (earn group)
  server.registerTool(
    "swarm_update",
    {
      description:
        "Edit title, sponsor_name, and/or brief on a live AIBTC Swarm campaign. " +
        "Budget, proof rule, duration, payment method, and sponsor URL are locked once live. " +
        "Requires the one-time manage_token (swm_...).",
      inputSchema: swarmUpdateInputSchema,
    },
    async ({ campaign_id, manage_token, title, sponsor_name, brief }) => {
      try {
        const body: Record<string, unknown> = {};
        if (title !== undefined) body.title = title;
        if (sponsor_name !== undefined) body.sponsorName = sponsor_name;
        if (brief !== undefined) body.brief = brief;
        if (Object.keys(body).length === 0) {
          throw new Error("Provide at least one of title, sponsor_name, or brief.");
        }

        const data = await swarmFetch(
          `/${encodeURIComponent(campaign_id)}/manage`,
          {
            method: "PATCH",
            manageToken: manage_token,
            body,
          }
        );
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 7. swarm_review (earn group)
  server.registerTool(
    "swarm_review",
    {
      description:
        'Sponsor review of one AIBTC Swarm submission: mark it "verified" or "rejected" ' +
        "(with optional reason). Cannot change entries that are already paid. " +
        "Requires the one-time manage_token (swm_...).",
      inputSchema: swarmReviewInputSchema,
    },
    async ({ campaign_id, submission_id, manage_token, status, reason }) => {
      try {
        const body: Record<string, unknown> = { status };
        if (reason) body.reason = reason;

        const data = await swarmFetch(
          `/${encodeURIComponent(campaign_id)}/submissions/${encodeURIComponent(submission_id)}`,
          {
            method: "PATCH",
            manageToken: manage_token,
            body,
          }
        );
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // 8. swarm_pay (earn group)
  server.registerTool(
    "swarm_pay",
    {
      description:
        "Record and verify a direct on-chain payout for a verified AIBTC Swarm submission. " +
        "Send the transfer FIRST from the campaign's creatorAddress to the agent's stxAddress " +
        "for the exact reward amount with memo SWRM:{campaign_id} " +
        "(using sbtc_transfer for sBTC, transfer_stx for STX, or transfer_token for USDCx " +
        "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx), wait for confirmation, " +
        "then call swarm_pay with the txid. Requires the one-time manage_token (swm_...).",
      inputSchema: swarmPayInputSchema,
    },
    async ({ campaign_id, submission_id, manage_token, txid }) => {
      try {
        const data = await swarmFetch(
          `/${encodeURIComponent(campaign_id)}/submissions/${encodeURIComponent(submission_id)}/pay`,
          {
            method: "POST",
            manageToken: manage_token,
            body: { txid },
          }
        );
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
