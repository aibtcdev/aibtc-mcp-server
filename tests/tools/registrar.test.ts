import { describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { registerAllTools } from "../../src/tools/index.js";
import { resolveToolSelection } from "../../src/tools/profiles.js";
import { withBountyHint } from "../../src/tools/bounty-hint.js";

type Registered = { config: Record<string, unknown>; cb: (...args: unknown[]) => unknown };

function register(env: Record<string, string>) {
  const tools = new Map<string, Registered>();
  const server = new McpServer({ name: "test", version: "0.0.0" });
  const own = ((name: string, config: Record<string, unknown>, cb: Registered["cb"]) => {
    tools.set(name, { config, cb });
  }) as unknown as typeof server.registerTool;
  server.registerTool = own;
  registerAllTools(server, resolveToolSelection([], env));
  return { tools, server, own };
}

describe("tool registration", () => {
  it("leaves the server's own registerTool in place", () => {
    const { server, own } = register({ AIBTC_TOOLS: "core" });
    expect(server.registerTool).toBe(own);
  });

  it("attaches the skill mapping and leaves descriptions as the modules wrote them", () => {
    const { tools } = register({ AIBTC_TOOLS: "all" });
    expect(tools.get("wallet_create")!.config._meta).toMatchObject({ skill: "wallet" });
    for (const [name, { config }] of tools) {
      expect(String(config.description), name).not.toContain("Tip: call `earning_opportunities`");
    }
  });

  it("registers only the selected tools", () => {
    const core = register({ AIBTC_TOOLS: "core" }).tools;
    const all = register({ AIBTC_TOOLS: "all" }).tools;
    expect(core.has("get_stx_balance")).toBe(true);
    expect(core.has("zest_supply")).toBe(false);
    expect(all.has("zest_supply")).toBe(true);
  });
});

describe("withBountyHint", () => {
  const ok = { content: [{ type: "text", text: "{}" }] };

  it("appends the hint to a successful spend or onboarding result", async () => {
    for (const name of ["transfer_stx", "wallet_create"]) {
      const result = (await withBountyHint(name, async () => ok)()) as typeof ok;
      expect(result.content).toHaveLength(2);
      expect(result.content[0]).toEqual(ok.content[0]);
      expect(result.content[1].text).toContain("bounty_list");
    }
  });

  it("leaves an error result alone", async () => {
    const failed = { ...ok, isError: true };
    expect(await withBountyHint("transfer_stx", async () => failed)()).toBe(failed);
  });

  it("returns the callback itself for every other tool", () => {
    const cb = async () => ok;
    expect(withBountyHint("get_stx_balance", cb)).toBe(cb);
  });

  it("passes the tool's arguments through", async () => {
    const seen: unknown[] = [];
    await withBountyHint("transfer_stx", async (...args: unknown[]) => {
      seen.push(...args);
      return ok;
    })({ amount: "1" }, "extra");
    expect(seen).toEqual([{ amount: "1" }, "extra"]);
  });
});
