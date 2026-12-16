import { afterEach, describe, expect, it, vi } from "vitest";
import { timedFetch } from "../../src/utils/http.js";

afterEach(() => vi.unstubAllGlobals());

describe("timedFetch", () => {
  it("gives up after the time limit and names the host that did not answer", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
      )
    );
    await expect(timedFetch("https://slow.example/api/x?y=1", { method: "POST" }, 50)).rejects.toThrow(
      "POST https://slow.example/api/x did not answer within 0.05 s"
    );
  });

  it("keeps a caller's own signal", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(init.signal);
      return new Response("ok");
    });
    const own = new AbortController().signal;
    await timedFetch("https://a.example/", { signal: own });
    expect(seen[0]).toBe(own);
  });
});

describe("timedFetch body", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names the host when the body is still arriving at the limit", async () => {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason));
        },
      });
      return new Response(body);
    });
    const res = await timedFetch("https://slow.example/tx/abc", undefined, 50);
    await expect(res.json()).rejects.toThrow(
      "GET https://slow.example/tx/abc did not finish sending its answer within 0.05 s"
    );
  });
});
