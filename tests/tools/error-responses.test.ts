import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  createErrorResponse,
  createJsonErrorResponse,
  createJsonResponse,
  formatError,
} from "../../src/utils/index.js";

describe("formatError / createErrorResponse", () => {
  it("preserves non-empty string errors instead of returning Unknown error occurred", () => {
    expect(formatError("Failed to get inscription: tx not found")).toEqual({
      message: "Failed to get inscription: tx not found",
    });
    const res = createErrorResponse("Failed to submit listing: API 503");
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toBe("Error: Failed to submit listing: API 503");
  });

  it("falls back to Unknown error occurred for blank strings or non-errors", () => {
    expect(formatError("   ")).toEqual({ message: "Unknown error occurred" });
    expect(formatError(null)).toEqual({ message: "Unknown error occurred" });
  });
});

describe("createJsonErrorResponse", () => {
  it("keeps the JSON payload and marks the call failed", () => {
    const data = { error: "Pool not found", tokenX: "a" };
    const result = createJsonErrorResponse(data);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual(data);
    expect("isError" in createJsonResponse(data)).toBe(false);
  });
});

/** Top-level keys of the object literal that starts at `start` (just past its `{`). */
function topLevelText(source: string, start: number): string {
  let depth = 1;
  let flat = "";
  for (let i = start; i < source.length && depth > 0; i++) {
    const c = source[i];
    if ("{[(".includes(c)) depth++;
    else if ("}])".includes(c)) depth--;
    else if (depth === 1) flat += c;
  }
  return flat;
}

describe("tool error paths", () => {
  // A failure returned through createJsonResponse reaches the MCP client as a
  // successful call (and gets the bounty hint appended). Use
  // createJsonErrorResponse for a payload with `error` or `success: false`.
  it("never return an error payload as a successful response", () => {
    const dir = path.resolve("src/tools");
    const offenders: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const source = readFileSync(path.join(dir, file), "utf8");
      for (const match of source.matchAll(/\bcreateJsonResponse\(\{/g)) {
        const flat = topLevelText(source, match.index + match[0].length);
        if (/(^|[,\n])\s*(success:\s*false\b|error\s*:|error\s*(,|$))/.test(flat)) {
          offenders.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
        }
      }
      // inbox_auto_reply reports a batch: replies that were sent stay sent
      // when another one failed, so its summary is not an error result.
      if (file !== "inbox-auto-reply.tools.ts") {
        expect(source, `${file}: computed success flag sent as a successful response`).not.toMatch(
          /return createJsonResponse\(\{\s*success: (?!true\b)/
        );
      }
    }
    expect(offenders).toEqual([]);
  });
});
