import { describe, expect, it } from "vitest";
import {
  buildBountyCancel,
  bountyCancelInputSchema,
  buildBountySubmit,
  buildTeamConfirmMessage,
  buildTeamRemoveMessage,
  teammatesSchema,
} from "../../src/tools/bounty-scanner.tools.js";

// Formerly bounty-cancel.test.ts
describe("bounty-cancel", () => {
  const T = "2026-11-16T10:00:00.000Z";
  const URL = "https://gist.github.com/someone/123";

  describe("buildBountyCancel", () => {
    it("keeps the 3-field message and body when no reason or ruling link is given", () => {
      expect(buildBountyCancel("B", T)).toEqual({
        message: `AIBTC Bounty Cancel | B | ${T}`,
        body: {},
      });
    });

    it("treats empty strings as omitted", () => {
      expect(buildBountyCancel("B", T, "", "")).toEqual({
        message: `AIBTC Bounty Cancel | B | ${T}`,
        body: {},
      });
    });

    it("appends both fields when both are given", () => {
      expect(buildBountyCancel("B", T, "No passing entries", URL)).toEqual({
        message: `AIBTC Bounty Cancel | B | ${T} | No passing entries | ${URL}`,
        body: { reason: "No passing entries", rulingUrl: URL },
      });
    });

    it("signs an empty string for a missing ruling link", () => {
      expect(buildBountyCancel("B", T, "No passing entries")).toEqual({
        message: `AIBTC Bounty Cancel | B | ${T} | No passing entries | `,
        body: { reason: "No passing entries" },
      });
    });

    it("signs an empty string for a missing reason", () => {
      expect(buildBountyCancel("B", T, undefined, URL)).toEqual({
        message: `AIBTC Bounty Cancel | B | ${T} |  | ${URL}`,
        body: { rulingUrl: URL },
      });
    });
  });

  describe("bounty_cancel input schema", () => {
    const parse = (input: Record<string, unknown>) =>
      bountyCancelInputSchema.safeParse({ bounty_id: "B", ...input });

    it("accepts a cancel with neither field", () => {
      const r = parse({});
      expect(r.success).toBe(true);
      expect(r.data).toEqual({ bounty_id: "B" });
    });

    it("trims both fields, so the signed value has no surrounding whitespace", () => {
      const r = parse({ reason: "  no entry passed\n", ruling_url: ` ${URL} ` });
      expect(r.success).toBe(true);
      expect(r.data?.reason).toBe("no entry passed");
      expect(r.data?.ruling_url).toBe(URL);
    });

    it("checks the length after trimming", () => {
      expect(parse({ reason: ` ${"a".repeat(500)} ` }).success).toBe(true);
      expect(parse({ reason: "a".repeat(501) }).success).toBe(false);
      expect(parse({ ruling_url: `https://${"a".repeat(493)}` }).success).toBe(false);
    });

    it("rejects | in either field", () => {
      expect(parse({ reason: "a | https://b" }).success).toBe(false);
      expect(parse({ ruling_url: "https://example.com/a|b" }).success).toBe(false);
    });

    it("requires ruling_url to start with https://", () => {
      expect(parse({ ruling_url: "http://example.com/r" }).success).toBe(false);
      expect(parse({ ruling_url: "ftp://example.com/r" }).success).toBe(false);
      expect(parse({ ruling_url: "example.com/r" }).success).toBe(false);
    });

    it("lets whitespace-only values through as empty, which buildBountyCancel omits", () => {
      const r = parse({ reason: "   ", ruling_url: " " });
      expect(r.success).toBe(true);
      expect(buildBountyCancel("B", T, r.data?.reason, r.data?.ruling_url).body).toEqual({});
    });
  });
});

// Formerly bounty-team.test.ts
describe("bounty-team", () => {
  // The server rebuilds these strings byte for byte; a one-character mismatch
  // fails every signature. Expected values are copied from
  // https://aibtc.com/docs/bounties.txt ("Signed-message formats").
  const T = "2026-11-19T10:00:00.000Z";
  const LEAD = "bc1qlead000000000000000000000000000000000";
  const M1 = "bc1qmember1000000000000000000000000000000";
  const M2 = "bc1qmember2000000000000000000000000000000";
  const URL = "https://github.com/org/repo/pull/1";

  describe("buildBountySubmit", () => {
    it("signs the 6-field message for a solo submit", () => {
      expect(
        buildBountySubmit({ bountyId: "B1", submitterBtc: LEAD, message: "done", contentUrl: URL, signedAt: T })
      ).toEqual({
        message: `AIBTC Bounty Submit | B1 | ${LEAD} | done | ${URL} | ${T}`,
        body: { submitterBtcAddress: LEAD, message: "done", contentUrl: URL, signedAt: T },
      });
    });

    it("signs an empty contentUrl when omitted", () => {
      const { message, body } = buildBountySubmit({ bountyId: "B1", submitterBtc: LEAD, message: "done", signedAt: T });
      expect(message).toBe(`AIBTC Bounty Submit | B1 | ${LEAD} | done |  | ${T}`);
      expect(body).not.toHaveProperty("contentUrl");
    });

    it("signs and sends the message trimmed, as the server verifies it", () => {
      const { message, body } = buildBountySubmit({
        bountyId: "B1", submitterBtc: LEAD, message: "  done \n", signedAt: T,
      });
      expect(message).toBe(`AIBTC Bounty Submit | B1 | ${LEAD} | done |  | ${T}`);
      expect(body.message).toBe("done");
    });

    it("treats an empty teammates list as solo", () => {
      const { message, body } = buildBountySubmit({
        bountyId: "B1", submitterBtc: LEAD, message: "done", signedAt: T, teammates: [],
      });
      expect(message).toBe(`AIBTC Bounty Submit | B1 | ${LEAD} | done |  | ${T}`);
      expect(body).not.toHaveProperty("teammates");
    });

    it("appends teammates comma-joined in the order sent for a team submit", () => {
      expect(
        buildBountySubmit({
          bountyId: "B1", submitterBtc: LEAD, message: "done", contentUrl: URL, signedAt: T, teammates: [M2, M1],
        })
      ).toEqual({
        message: `AIBTC Bounty Submit | B1 | ${LEAD} | done | ${URL} | ${T} | ${M2},${M1}`,
        body: { submitterBtcAddress: LEAD, message: "done", contentUrl: URL, signedAt: T, teammates: [M2, M1] },
      });
    });
  });

  describe("team confirm / remove messages", () => {
    it("builds the confirm message", () => {
      expect(buildTeamConfirmMessage("B1", "S1", M1, T)).toBe(
        `AIBTC Bounty Team Confirm | B1 | S1 | ${M1} | ${T}`
      );
    });

    it("builds the remove message", () => {
      expect(buildTeamRemoveMessage("B1", "S1", M2, T)).toBe(
        `AIBTC Bounty Team Remove | B1 | S1 | ${M2} | ${T}`
      );
    });
  });

  describe("teammatesSchema", () => {
    const M3 = "bc1qmember3000000000000000000000000000000";
    const M4 = "bc1qmember4000000000000000000000000000000";

    it("accepts up to 4 addresses and trims them", () => {
      expect(teammatesSchema.parse([` ${M1} `, M2, M3, M4])).toEqual([M1, M2, M3, M4]);
    });

    it("rejects more than 4", () => {
      expect(teammatesSchema.safeParse([M1, M2, M3, M4, LEAD]).success).toBe(false);
    });

    it("rejects the same teammate twice, including after trimming", () => {
      expect(teammatesSchema.safeParse([M1, ` ${M1}`]).success).toBe(false);
    });

    it("rejects separators that would change the signed message", () => {
      expect(teammatesSchema.safeParse([`${M1},${M2}`]).success).toBe(false);
      expect(teammatesSchema.safeParse([`${M1}|x`]).success).toBe(false);
      expect(teammatesSchema.safeParse([""]).success).toBe(false);
    });
  });
});
