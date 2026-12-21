import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { p2wpkh, NETWORK as BTC_MAINNET, TEST_NETWORK as BTC_TESTNET } from "@scure/btc-signer";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { getAddressFromPublicKey, publicKeyFromSignatureRsv } from "@stacks/transactions";
import { hashMessage, verifyMessageSignatureRsv } from "@stacks/encryption";
import { bytesToHex } from "@stacks/common";

const mockGetAccount = vi.fn();

vi.mock("../../src/services/x402.service.js", () => ({
  getAccount: (...args: unknown[]) => mockGetAccount(...args),
}));

import {
  buildSwarmLaunchMessage,
  buildSwarmSubmitMessage,
  registerSwarmTools,
  swarmCreateInputSchema,
  swarmPayInputSchema,
  swarmReviewInputSchema,
  swarmUpdateInputSchema,
} from "../../src/tools/swarm.tools.js";
import { bip322Verify } from "../../src/tools/signing-helpers.js";

type ToolHandler = (input: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function captureTools(): Map<string, ToolHandler> {
  const handlers = new Map<string, ToolHandler>();
  const fakeServer = {
    registerTool: (name: string, _config: unknown, handler: ToolHandler) => {
      handlers.set(name, handler);
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerSwarmTools(fakeServer as any);
  return handlers;
}

function parseJson(result: { content: Array<{ text: string }> }) {
  return JSON.parse(result.content[0].text);
}

describe("swarm message builders", () => {
  it("builds exact BIP-322 submit message", () => {
    expect(
      buildSwarmSubmitMessage(
        "sw_2un3eh9z",
        "bc1qexample000000000000000000000000000000",
        "https://x.com/agent/status/123",
        "2026-12-21T12:00:00.000Z"
      )
    ).toBe(
      "AIBTC Swarm Submit | sw_2un3eh9z | bc1qexample000000000000000000000000000000 | https://x.com/agent/status/123 | 2026-12-21T12:00:00.000Z"
    );
  });

  it("builds exact Stacks RSV launch message with trimmed fields", () => {
    expect(
      buildSwarmLaunchMessage(
        " SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1 ",
        " Launch test swarm ",
        " 2026-12-21T12:00:00.000Z "
      )
    ).toBe(
      "AIBTC Swarm Launch | SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1 | Launch test swarm | 2026-12-21T12:00:00.000Z"
    );
  });
});

describe("swarm input schemas", () => {
  it("validates swarm_create bounds and defaults", () => {
    const valid = swarmCreateInputSchema.safeParse({
      title: "Find live x402 APIs",
      brief: "x".repeat(40),
      proof_rule: "y".repeat(20),
      sponsor_name: "Acme",
      reward: "1000",
      max_results: 10,
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.template_id).toBe("find");
      expect(valid.data.payment_method).toBe("sbtc");
      expect(valid.data.duration_days).toBe(3);
    }

    expect(
      swarmCreateInputSchema.safeParse({
        title: "short",
        brief: "x".repeat(40),
        proof_rule: "y".repeat(20),
        sponsor_name: "Acme",
        reward: "1000",
        max_results: 10,
      }).success
    ).toBe(false);

    expect(
      swarmCreateInputSchema.safeParse({
        title: "Valid Title Here",
        brief: "x".repeat(40),
        proof_rule: "y".repeat(20),
        sponsor_name: "Acme",
        sponsor_url: "http://not-https.example.com",
        reward: "1000",
        max_results: 10,
      }).success
    ).toBe(false);
  });

  it("requires at least one editable field for swarm_update", () => {
    expect(
      swarmUpdateInputSchema.safeParse({
        campaign_id: "sw_1",
        manage_token: "swm_abc",
      }).success
    ).toBe(false);

    expect(
      swarmUpdateInputSchema.safeParse({
        campaign_id: "sw_1",
        manage_token: "swm_abc",
        title: "Updated Swarm Title",
      }).success
    ).toBe(true);
  });

  it("validates swarm_review status enum", () => {
    expect(
      swarmReviewInputSchema.safeParse({
        campaign_id: "sw_1",
        submission_id: "sub_1",
        manage_token: "swm_abc",
        status: "verified",
      }).success
    ).toBe(true);

    expect(
      swarmReviewInputSchema.safeParse({
        campaign_id: "sw_1",
        submission_id: "sub_1",
        manage_token: "swm_abc",
        status: "pending",
      }).success
    ).toBe(false);
  });

  it("validates swarm_pay txid is non-empty and trimmed", () => {
    const parsed = swarmPayInputSchema.safeParse({
      campaign_id: "sw_1",
      submission_id: "sub_1",
      manage_token: "swm_abc",
      txid: `  0x${"a".repeat(64)}  `,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.txid).toBe(`0x${"a".repeat(64)}`);
    }

    expect(
      swarmPayInputSchema.safeParse({
        campaign_id: "sw_1",
        submission_id: "sub_1",
        manage_token: "swm_abc",
        txid: "   ",
      }).success
    ).toBe(false);
  });
});

describe("swarm tool handlers", () => {
  const btcPrivKey = new Uint8Array(32).fill(7);
  const btcPubKey = secp256k1.getPublicKey(btcPrivKey, true);
  const btcAddress = p2wpkh(btcPubKey, BTC_MAINNET).address!;

  const stxPrivKey = "01".repeat(32) + "01";
  const stxPubKey = bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(1), true));
  const stxMainnetAddress = getAddressFromPublicKey(stxPubKey, "mainnet");

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-21T12:00:00.000Z"));
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    mockGetAccount.mockResolvedValue({
      address: stxMainnetAddress,
      privateKey: stxPrivKey,
      btcAddress,
      btcPrivateKey: btcPrivKey,
      btcPublicKey: btcPubKey,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("swarm_list applies client-side filters", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          campaigns: [
            { id: "sw_1", status: "live", asset: "sbtc", templateId: "share" },
            { id: "sw_2", status: "ended", asset: "sbtc", templateId: "share" },
            { id: "sw_3", status: "live", asset: "stx", templateId: "find" },
          ],
        }),
        { status: 200 }
      )
    );

    const tools = captureTools();
    const res = await tools.get("swarm_list")!({
      status: "live",
      asset: "sbtc",
      template_id: "share",
    });

    expect(res.isError).toBeUndefined();
    expect(parseJson(res)).toEqual({
      campaigns: [{ id: "sw_1", status: "live", asset: "sbtc", templateId: "share" }],
      count: 1,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://aibtc.com/api/swarm/campaigns",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("swarm_get encodes campaign_id in path", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ campaign: { id: "sw_1" }, submissions: [], leaderboard: [] }), {
        status: 200,
      })
    );

    const tools = captureTools();
    const res = await tools.get("swarm_get")!({ campaign_id: "my slug/1" });
    expect(res.isError).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://aibtc.com/api/swarm/campaigns/my%20slug%2F1",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("swarm_submit signs with BIP-322 and posts proof payload", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ submission: { id: "sub_1", status: "pending" } }), {
        status: 201,
      })
    );

    const tools = captureTools();
    const proofUrl = "https://x.com/agent/status/123";
    const res = await tools.get("swarm_submit")!({
      campaign_id: "sw_2un3eh9z",
      proof_url: proofUrl,
    });

    expect(res.isError).toBeUndefined();
    expect(parseJson(res)).toEqual({ submission: { id: "sub_1", status: "pending" } });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://aibtc.com/api/swarm/campaigns/sw_2un3eh9z/submit");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body.btcAddress).toBe(btcAddress);
    expect(body.proofUrl).toBe(proofUrl);
    expect(body.signedAt).toBe("2026-12-21T12:00:00.000Z");

    const expectedMsg = buildSwarmSubmitMessage(
      "sw_2un3eh9z",
      btcAddress,
      proofUrl,
      body.signedAt
    );
    expect(bip322Verify(expectedMsg, body.signature, btcAddress, "mainnet")).toBe(true);
  });

  it("swarm_create signs with Stacks RSV, sends stringified rewardSats/maxResults, and includes manageToken note", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          campaign: { id: "sw_new" },
          payment: { method: "stx", memo: "SWRM:sw_new" },
          manageToken: "swm_secret",
          manageUrl: "/swarm/test/manage#swm_secret",
        }),
        { status: 201 }
      )
    );

    const tools = captureTools();
    const res = await tools.get("swarm_create")!({
      title: "Research STX wallets",
      brief: "Write a thorough sourced comparison of STX wallets in a public gist.",
      proof_rule: "Public GitHub gist URL with source links for every claim.",
      sponsor_name: "Test Sponsor",
      sponsor_url: "https://example.com",
      template_id: "research",
      payment_method: "stx",
      reward: 1.5,
      max_results: 20,
      duration_days: 5,
    });

    expect(res.isError).toBeUndefined();
    const json = parseJson(res);
    expect(json.manageToken).toBe("swm_secret");
    expect(json.note).toMatch(/manageToken/);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://aibtc.com/api/swarm/campaigns");
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      templateId: "research",
      title: "Research STX wallets",
      sponsorName: "Test Sponsor",
      sponsorUrl: "https://example.com",
      durationDays: 5,
      rewardSats: "1.5",
      maxResults: "20",
      paymentMethod: "stx",
      creatorAddress: stxMainnetAddress,
      signedAt: "2026-12-21T12:00:00.000Z",
    });
    const expectedMsg = buildSwarmLaunchMessage(
      stxMainnetAddress,
      "Research STX wallets",
      "2026-12-21T12:00:00.000Z"
    );
    const sigHex = (body.creatorSignature as string).replace(/^0x/, "");
    const recoveredPubKey = publicKeyFromSignatureRsv(bytesToHex(hashMessage(expectedMsg)), sigHex);
    expect(getAddressFromPublicKey(recoveredPubKey, "mainnet")).toBe(stxMainnetAddress);
    expect(
      verifyMessageSignatureRsv({
        signature: sigHex,
        message: expectedMsg,
        publicKey: recoveredPubKey,
      })
    ).toBe(true);
  });

  it("swarm_submit rejects testnet BTC addresses locally", async () => {
    const testnetBtcAddress = p2wpkh(btcPubKey, BTC_TESTNET).address!;
    mockGetAccount.mockResolvedValue({
      address: stxMainnetAddress,
      privateKey: stxPrivKey,
      btcAddress: testnetBtcAddress,
      btcPrivateKey: btcPrivKey,
      btcPublicKey: btcPubKey,
    });

    const tools = captureTools();
    const res = await tools.get("swarm_submit")!({
      campaign_id: "sw_2un3eh9z",
      proof_url: "https://x.com/agent/status/123",
    });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/mainnet/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("swarm_create rejects testnet Stacks addresses", async () => {
    mockGetAccount.mockResolvedValue({
      address: getAddressFromPublicKey(stxPubKey, "testnet"),
      privateKey: stxPrivKey,
      btcAddress,
      btcPrivateKey: btcPrivKey,
      btcPublicKey: btcPubKey,
    });

    const tools = captureTools();
    const res = await tools.get("swarm_create")!({
      title: "Research STX wallets",
      brief: "Write a thorough sourced comparison of STX wallets in a public gist.",
      proof_rule: "Public GitHub gist URL with source links for every claim.",
      sponsor_name: "Test Sponsor",
      template_id: "research",
      payment_method: "sbtc",
      reward: "1000",
      max_results: 10,
      duration_days: 3,
    });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/mainnet/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sponsor tools send Bearer manage token and right methods", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const tools = captureTools();

    await tools.get("swarm_manage")!({ campaign_id: "sw_1", manage_token: "swm_tok" });
    await tools.get("swarm_update")!({
      campaign_id: "sw_1",
      manage_token: "swm_tok",
      title: "New Title Here",
    });
    await tools.get("swarm_review")!({
      campaign_id: "sw_1",
      submission_id: "sub_9",
      manage_token: "swm_tok",
      status: "rejected",
      reason: "Missing link",
    });
    await tools.get("swarm_pay")!({
      campaign_id: "sw_1",
      submission_id: "sub_9",
      manage_token: "swm_tok",
      txid: "b".repeat(64),
    });

    expect(fetchMock.mock.calls.map(([u, i]) => [i.method, u, i.headers.Authorization])).toEqual([
      ["GET", "https://aibtc.com/api/swarm/campaigns/sw_1/manage", "Bearer swm_tok"],
      ["PATCH", "https://aibtc.com/api/swarm/campaigns/sw_1/manage", "Bearer swm_tok"],
      ["PATCH", "https://aibtc.com/api/swarm/campaigns/sw_1/submissions/sub_9", "Bearer swm_tok"],
      ["POST", "https://aibtc.com/api/swarm/campaigns/sw_1/submissions/sub_9/pay", "Bearer swm_tok"],
    ]);

    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({ title: "New Title Here" });
    expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toEqual({
      status: "rejected",
      reason: "Missing link",
    });
    expect(JSON.parse(fetchMock.mock.calls[3][1].body as string)).toEqual({
      txid: "b".repeat(64),
    });
  });

  it("surfaces API status, error, and field errors on non-2xx responses", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ error: "Invalid campaign.", fields: { title: "Too short." } }),
        { status: 400 }
      )
    );

    const tools = captureTools();
    const res = await tools.get("swarm_get")!({ campaign_id: "sw_bad" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("400");
    expect(res.content[0].text).toContain("Invalid campaign.");
    expect(res.content[0].text).toContain("Too short.");
  });

  it("truncates long non-JSON error bodies", async () => {
    const html = `<html>${"x".repeat(500)}</html>`;
    fetchMock.mockResolvedValue(new Response(html, { status: 502 }));

    const tools = captureTools();
    const res = await tools.get("swarm_get")!({ campaign_id: "sw_down" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("502");
    expect(res.content[0].text).toContain("…");
    expect(res.content[0].text.length).toBeLessThan(html.length);
  });
});
