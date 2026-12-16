import { describe, expect, it } from "vitest";
import { createPool, queryRelays } from "../../src/tools/nostr.tools.js";

describe("Nostr relay that refuses the connection", () => {
  // With Node's built-in WebSocket, nostr-tools recursed on this until the
  // stack overflowed and the whole server process died.
  it("is reported as unreachable, and the process survives", async () => {
    const relays = ["wss://127.0.0.1:1"];
    const pool = createPool();
    try {
      await expect(queryRelays(pool, relays, { kinds: [1], limit: 1 })).rejects.toThrow(
        "No Nostr relay could be reached: wss://127.0.0.1:1"
      );
    } finally {
      pool.close(relays);
    }
  });
});
