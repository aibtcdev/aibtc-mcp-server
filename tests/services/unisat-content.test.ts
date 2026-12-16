import { afterEach, describe, expect, it, vi } from "vitest";
import { UnisatIndexer } from "../../src/services/unisat-indexer.js";

afterEach(() => vi.unstubAllGlobals());

const json = (body: string) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } })));

describe("UnisatIndexer.getInscriptionContent", () => {
  it("returns JSON content that is null or a number as the content", async () => {
    json("null");
    await expect(new UnisatIndexer("mainnet").getInscriptionContent("a".repeat(64) + "i0")).resolves.toBe("null");
    json("42");
    await expect(new UnisatIndexer("mainnet").getInscriptionContent("a".repeat(64) + "i0")).resolves.toBe("42");
  });

  it("reports Unisat's error body as an error", async () => {
    json(JSON.stringify({ code: -1, msg: "inscription not found", data: null }));
    await expect(new UnisatIndexer("mainnet").getInscriptionContent("bad")).rejects.toThrow("inscription not found");
  });
});
