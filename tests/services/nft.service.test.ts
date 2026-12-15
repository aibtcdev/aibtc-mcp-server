import { describe, expect, it, vi } from "vitest";
import { contractPrincipalCV, noneCV, responseOkCV, serializeCV, someCV, standardPrincipalCV, uintCV } from "@stacks/transactions";

const callReadOnlyFunction = vi.fn();
const getContractInterface = vi.fn(async () => ({
  functions: [{ name: "get-owner" }],
  non_fungible_tokens: [{ name: "thing" }],
}));

vi.mock("../../src/services/hiro-api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hiro-api.js")>()),
  getHiroApi: () => ({ callReadOnlyFunction, getContractInterface }),
}));

const { NftService } = await import("../../src/services/nft.service.js");

const CONTRACT = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7.thing";
const OWNER = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";
/** What /v2/contracts/call-read returns: the value hex-serialized with a 0x prefix. */
const readResult = (cv: Parameters<typeof serializeCV>[0]) => ({ okay: true, result: `0x${serializeCV(cv)}` });

describe("NftService.getOwner", () => {
  const service = new NftService("mainnet");

  it("decodes (ok (some principal))", async () => {
    callReadOnlyFunction.mockResolvedValueOnce(readResult(responseOkCV(someCV(standardPrincipalCV(OWNER)))));
    expect(await service.getOwner(CONTRACT, 1, OWNER)).toBe(OWNER);
  });

  it("decodes a contract owner", async () => {
    callReadOnlyFunction.mockResolvedValueOnce(readResult(responseOkCV(someCV(contractPrincipalCV(OWNER, "vault")))));
    expect(await service.getOwner(CONTRACT, 1, OWNER)).toBe(`${OWNER}.vault`);
  });

  it("returns null for (ok none)", async () => {
    callReadOnlyFunction.mockResolvedValueOnce(readResult(responseOkCV(noneCV())));
    expect(await service.getOwner(CONTRACT, 1, OWNER)).toBeNull();
  });
});

describe("NftService.getCollectionInfo", () => {
  it("reads totalSupply from get-last-token-id", async () => {
    callReadOnlyFunction.mockResolvedValueOnce(readResult(responseOkCV(uintCV(1234))));
    const info = await new NftService("mainnet").getCollectionInfo(CONTRACT);
    expect(info.totalSupply).toBe(1234);
  });
});
