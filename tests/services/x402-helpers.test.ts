import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { paymentIdMemo, isSponsoredRequirement, createPlainClient } from "../../src/services/x402.service.js";
import type { AddressInfo } from "node:net";
import http from "node:http";

// Formerly x402-payment-memo.test.ts
describe("x402-payment-memo", () => {
  describe("paymentIdMemo", () => {
    it("cuts a 36-char UUID to its first 34 bytes", () => {
      const id = "123e4567-e89b-12d3-a456-426614174000";
      expect(paymentIdMemo({ payment_id: id })).toBe(id.slice(0, 34));
    });

    it("keeps a payment_id that fits", () => {
      expect(paymentIdMemo({ payment_id: "pay_abc" })).toBe("pay_abc");
    });

    it("never splits a multi-byte character", () => {
      const memo = paymentIdMemo({ payment_id: "a".repeat(33) + "é" });
      expect(memo).toBe("a".repeat(33));
      expect(Buffer.byteLength(memo!, "utf8")).toBeLessThanOrEqual(34);
    });

    it("returns undefined without a string payment_id", () => {
      expect(paymentIdMemo(undefined)).toBeUndefined();
      expect(paymentIdMemo({})).toBeUndefined();
      expect(paymentIdMemo({ payment_id: "" })).toBeUndefined();
      expect(paymentIdMemo({ payment_id: 42 })).toBeUndefined();
    });
  });
});

// Formerly x402-sponsored-requirement.test.ts
describe("x402-sponsored-requirement", () => {
  const FEE_PAYER = "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP";

  describe("isSponsoredRequirement", () => {
    it("is sponsored when the requirement names a fee payer", () => {
      expect(isSponsoredRequirement({ feePayer: FEE_PAYER })).toBe(true);
    });

    it("is sponsored on `sponsored: true` without a fee payer", () => {
      expect(isSponsoredRequirement({ sponsored: true })).toBe(true);
    });

    it("lets an explicit `sponsored: false` win over a fee payer", () => {
      expect(isSponsoredRequirement({ sponsored: false, feePayer: FEE_PAYER })).toBe(false);
    });

    it("ignores an empty or non-string fee payer", () => {
      expect(isSponsoredRequirement({ feePayer: "" })).toBe(false);
      expect(isSponsoredRequirement({ feePayer: 1 })).toBe(false);
    });

    it("is self-paid without either signal", () => {
      expect(isSponsoredRequirement(undefined)).toBe(false);
      expect(isSponsoredRequirement({ pricing: {} })).toBe(false);
    });
  });
});

// Formerly x402-redirect-headers.test.ts
describe("x402-redirect-headers", () => {
  // Origin A answers /cross with a 307 to origin B and /same with a 307 to its
  // own /landing; both landings record the headers they receive.
  let serverA: http.Server;
  let serverB: http.Server;
  let urlA: string;
  let urlB: string;
  const received: Record<string, http.IncomingHttpHeaders> = {};

  function listen(handler: http.RequestListener): Promise<[http.Server, string]> {
    return new Promise((resolve) => {
      const server = http.createServer(handler);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        resolve([server, `http://127.0.0.1:${port}`]);
      });
    });
  }

  beforeAll(async () => {
    [serverB, urlB] = await listen((req, res) => {
      received.b = req.headers;
      res.end("{}");
    });
    [serverA, urlA] = await listen((req, res) => {
      if (req.url === "/cross") {
        res.writeHead(307, { location: `${urlB}/landing` }).end();
      } else if (req.url === "/same") {
        res.writeHead(307, { location: "/landing" }).end();
      } else {
        received.a = req.headers;
        res.end("{}");
      }
    });
  });

  afterAll(() => {
    serverA.close();
    serverB.close();
  });

  const PAYMENT_HEADERS = { "payment-signature": "signed-v2", "X-PAYMENT": "signed-v1" };

  describe("x402 client redirects", () => {
    it("drops payment headers on a redirect to another origin", async () => {
      await createPlainClient().get(`${urlA}/cross`, { headers: PAYMENT_HEADERS });
      expect(received.b["payment-signature"]).toBeUndefined();
      expect(received.b["x-payment"]).toBeUndefined();
    });

    it("keeps payment headers on a same-origin redirect", async () => {
      await createPlainClient().get(`${urlA}/same`, { headers: PAYMENT_HEADERS });
      expect(received.a["payment-signature"]).toBe("signed-v2");
      expect(received.a["x-payment"]).toBe("signed-v1");
    });
  });
});
