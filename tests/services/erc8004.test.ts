import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  boolCV,
  bufferCV,
  intCV,
  listCV,
  noneCV,
  principalCV,
  responseOkCV,
  serializeCV,
  someCV,
  stringUtf8CV,
  tupleCV,
  uintCV,
  type ClarityValue,
} from "@stacks/transactions";

const { mockCallReadOnly, mockCallContract, mockSponsoredCall } = vi.hoisted(() => ({
  mockCallReadOnly: vi.fn(),
  mockCallContract: vi.fn(),
  mockSponsoredCall: vi.fn(),
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({
    callReadOnlyFunction: mockCallReadOnly,
  }),
  HiroApiService: vi.fn(),
}));

vi.mock("../../src/transactions/builder.js", () => ({
  callContract: mockCallContract,
}));

vi.mock("../../src/transactions/sponsor-builder.js", () => ({
  sponsoredContractCall: mockSponsoredCall,
}));

import { Erc8004Service } from "../../src/services/erc8004.service.js";

function toHex(cv: ClarityValue): string {
  const s = serializeCV(cv);
  return typeof s === "string"
    ? s.startsWith("0x")
      ? s
      : `0x${s}`
    : `0x${Buffer.from(s).toString("hex")}`;
}

const CALLER = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const CLIENT_A = "SP16H0KE0BPR4XNQ64115V5Y1V3XTPGMWG5YPC9TR";
const CLIENT_B = "SP3DXF96WS0F49QNQERHHGHRDHVB6V1A2HSMEQWPB";
const MOCK_ACCOUNT = {
  address: CALLER,
  privateKey: "00".repeat(32),
  network: "mainnet",
} as any;

describe("Erc8004Service (v2 contract ABI)", () => {
  let service: Erc8004Service;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new Erc8004Service("mainnet");
  });

  it("getIdentity unwraps bare optional get-uri and get-agent-wallet", async () => {
    mockCallReadOnly
      .mockResolvedValueOnce({
        okay: true,
        result: toHex(responseOkCV(someCV(principalCV(CLIENT_A)))),
      })
      .mockResolvedValueOnce({
        okay: true,
        result: toHex(someCV(stringUtf8CV("https://arc0.me/agent.json"))),
      })
      .mockResolvedValueOnce({
        okay: true,
        result: toHex(someCV(principalCV(CLIENT_A))),
      });

    const info = await service.getIdentity(1, CALLER);
    expect(info).toEqual({
      agentId: 1,
      owner: CLIENT_A,
      uri: "https://arc0.me/agent.json",
      wallet: CLIENT_A,
    });
  });

  it("getMetadata unwraps bare optional buffer", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(someCV(bufferCV(Buffer.from("arc", "utf8")))),
    });

    const value = await service.getMetadata(1, "name", CALLER);
    expect(value).toBe("0x617263");
  });

  it("setApproval calls set-approval-for-all with (agentId, operator, approved)", async () => {
    mockCallContract.mockResolvedValueOnce({ txid: "0xabc" });
    await service.setApproval(MOCK_ACCOUNT, 5, CLIENT_A, true);

    expect(mockCallContract).toHaveBeenCalledWith(
      MOCK_ACCOUNT,
      expect.objectContaining({
        functionName: "set-approval-for-all",
        functionArgs: [uintCV(5), principalCV(CLIENT_A), boolCV(true)],
      })
    );
  });

  it("setWallet calls set-agent-wallet-direct", async () => {
    mockCallContract.mockResolvedValueOnce({ txid: "0xdef" });
    await service.setWallet(MOCK_ACCOUNT, 5);

    expect(mockCallContract).toHaveBeenCalledWith(
      MOCK_ACCOUNT,
      expect.objectContaining({
        functionName: "set-agent-wallet-direct",
        functionArgs: [uintCV(5)],
      })
    );
  });

  it("getReputation unwraps bare summary tuple", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(
        tupleCV({
          count: uintCV(2),
          "summary-value": intCV(5_000_000_000_000_000_000n),
          "summary-value-decimals": uintCV(18),
        })
      ),
    });

    const rep = await service.getReputation(0, CALLER);
    expect(rep).toEqual({
      agentId: 0,
      totalFeedback: 2,
      summaryValue: "5000000000000000000",
      summaryValueDecimals: 18,
    });
  });

  it("getFeedbackCount unwraps bare uint", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(uintCV(7)),
    });
    expect(await service.getFeedbackCount(0, CALLER)).toBe(7);
  });

  it("getClients calls get-clients with optional cursor and parses bare tuple", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(
        tupleCV({
          clients: listCV([principalCV(CLIENT_A), principalCV(CLIENT_B)]),
          cursor: someCV(uintCV(14)),
        })
      ),
    });

    const page = await service.getClients(0, CALLER, 0);
    expect(mockCallReadOnly).toHaveBeenCalledWith(
      expect.stringContaining("reputation-registry-v2"),
      "get-clients",
      [uintCV(0), noneCV()],
      CALLER
    );
    expect(page).toEqual({
      clients: [CLIENT_A, CLIENT_B],
      nextCursor: 14,
    });
  });

  it("readAllFeedback calls native read-all-feedback and decodes items and cursor", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(
        tupleCV({
          cursor: noneCV(),
          items: listCV([
            tupleCV({
              client: principalCV(CLIENT_A),
              index: uintCV(1),
              "is-revoked": boolCV(false),
              tag1: stringUtf8CV("x402-inbox"),
              tag2: stringUtf8CV("responsive"),
              value: intCV(5),
              "value-decimals": uintCV(0),
              "wad-value": intCV(5_000_000_000_000_000_000n),
            }),
          ]),
        })
      ),
    });

    const page = await service.readAllFeedback(0, CALLER, "x402-inbox");
    expect(mockCallReadOnly).toHaveBeenCalledWith(
      expect.stringContaining("reputation-registry-v2"),
      "read-all-feedback",
      [uintCV(0), someCV(stringUtf8CV("x402-inbox")), noneCV(), boolCV(false), noneCV()],
      CALLER
    );
    expect(page.entries).toEqual([
      {
        client: CLIENT_A,
        index: 1,
        value: 5,
        valueDecimals: 0,
        wadValue: "5000000000000000000",
        tag1: "x402-inbox",
        tag2: "responsive",
        isRevoked: false,
        revoked: false,
      },
    ]);
    expect(page.nextCursor).toBeUndefined();
  });

  it("getFeedback calls read-feedback directly when client is provided", async () => {
    mockCallReadOnly.mockResolvedValueOnce({
      okay: true,
      result: toHex(
        someCV(
          tupleCV({
            "is-revoked": boolCV(false),
            tag1: stringUtf8CV("x402-inbox"),
            tag2: stringUtf8CV("responsive"),
            value: intCV(5),
            "value-decimals": uintCV(0),
            "wad-value": intCV(5_000_000_000_000_000_000n),
          })
        )
      ),
    });

    const fb = await service.getFeedback(0, 1, CALLER, CLIENT_A);
    expect(mockCallReadOnly).toHaveBeenCalledWith(
      expect.stringContaining("reputation-registry-v2"),
      "read-feedback",
      [uintCV(0), principalCV(CLIENT_A), uintCV(1)],
      CALLER
    );
    expect(fb).toEqual({
      client: CLIENT_A,
      value: 5,
      valueDecimals: 0,
      wadValue: "5000000000000000000",
      tag1: "x402-inbox",
      tag2: "responsive",
      isRevoked: false,
    });
  });

  it("getApprovedLimit and getLastIndex unwrap bare uint", async () => {
    mockCallReadOnly
      .mockResolvedValueOnce({ okay: true, result: toHex(uintCV(10)) })
      .mockResolvedValueOnce({ okay: true, result: toHex(uintCV(3)) });

    expect(await service.getApprovedLimit(0, CLIENT_A, CALLER)).toBe(10);
    expect(await service.getLastIndex(0, CLIENT_A, CALLER)).toBe(3);
  });

  it("getValidationStatus and getValidationSummary unwrap bare v2 values", async () => {
    const hash = Buffer.alloc(32, 0xaa);
    mockCallReadOnly
      .mockResolvedValueOnce({
        okay: true,
        result: toHex(
          someCV(
            tupleCV({
              validator: principalCV(CLIENT_A),
              "agent-id": uintCV(1),
              response: uintCV(95),
              "response-hash": bufferCV(hash),
              tag: stringUtf8CV("audit"),
              "last-update": uintCV(123456),
              "has-response": boolCV(true),
            })
          )
        ),
      })
      .mockResolvedValueOnce({
        okay: true,
        result: toHex(
          tupleCV({
            count: uintCV(4),
            "avg-response": uintCV(92),
          })
        ),
      });

    const status = await service.getValidationStatus(hash, CALLER);
    expect(status?.validator).toBe(CLIENT_A);
    expect(status?.response).toBe(95);
    expect(status?.hasResponse).toBe(true);

    const summary = await service.getValidationSummary(1, CALLER);
    expect(summary).toEqual({ count: 4, avgResponse: 92 });
  });
});

describe("Erc8004Service surfaces read failures", () => {
  let service: Erc8004Service;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new Erc8004Service("mainnet");
  });

  it("getFeedbackCount throws when the read-only call fails", async () => {
    mockCallReadOnly.mockResolvedValueOnce({ okay: false, cause: "NoSuchContract" });
    await expect(service.getFeedbackCount(0, CALLER)).rejects.toThrow(/NoSuchContract/);
  });

  it("getClients throws on a contract (err ...) instead of returning no clients", async () => {
    const { responseErrorCV } = await import("@stacks/transactions");
    mockCallReadOnly.mockResolvedValueOnce({ okay: true, result: toHex(responseErrorCV(uintCV(3000))) });
    await expect(service.getClients(0, CALLER)).rejects.toThrow(/err/);
  });

  it("getIdentity throws when the URI read fails", async () => {
    mockCallReadOnly
      .mockResolvedValueOnce({ okay: true, result: toHex(responseOkCV(someCV(principalCV(CLIENT_A)))) })
      .mockResolvedValueOnce({ okay: false, cause: "timeout" });
    await expect(service.getIdentity(1, CALLER)).rejects.toThrow(/Failed to read URI for agent 1: timeout/);
  });
});
