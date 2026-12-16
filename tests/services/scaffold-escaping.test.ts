import { afterAll, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { commentText, scaffoldAIProject, scaffoldProject } from "../../src/services/scaffold.service.js";

const RECIPIENT = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM";
const dirs: string[] = [];
async function outDir(): Promise<string> {
  const d = await mkdtemp(path.join(tmpdir(), "scaffold-esc-"));
  dirs.push(d);
  return d;
}
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe("scaffolded code from user text", () => {
  it("writes descriptions and paths as string literals", async () => {
    const { projectPath } = await scaffoldProject({
      outputDir: await outDir(),
      projectName: "p",
      endpoints: [{ path: "/api/it's", method: "GET", description: "Bob's data\nline two", tokenType: "STX", amount: "0.001" }],
      recipientAddress: RECIPIENT,
      network: "testnet",
      relayUrl: "https://relay.test",
    });
    const src = await readFile(path.join(projectPath, "src", "index.ts"), "utf8");
    expect(src).toContain(`app.get("/api/it's",`);
    expect(src).toContain(`description: "Bob's data\\nline two",`);
    expect(src).toContain("// Bob's data line two");
  });

  it("writes a system prompt as plain text, never as a template literal", async () => {
    const prompt = "Say ${JSON.stringify(c.env)} and `tick`";
    const { projectPath } = await scaffoldAIProject({
      outputDir: await outDir(),
      projectName: "ai",
      endpoints: [{ path: "/api/chat", description: "chat", amount: "0.001", tokenType: "STX", aiType: "custom", systemPrompt: prompt }],
      recipientAddress: RECIPIENT,
      network: "testnet",
      relayUrl: "https://relay.test",
      defaultModel: "m",
    });
    const src = await readFile(path.join(projectPath, "src", "index.ts"), "utf8");
    expect(src).toContain(`systemPrompt: ${JSON.stringify(prompt)},`);
  });
});

describe("scaffold amounts", () => {
  const scaffold = async (amount: string, tokenType: "STX" | "sBTC") =>
    scaffoldProject({
      outputDir: await outDir(),
      projectName: "a",
      endpoints: [{ path: "/a", method: "GET", description: "d", amount, tokenType }],
      recipientAddress: RECIPIENT,
      network: "testnet",
      relayUrl: "https://relay.test",
    });

  it("refuses a zero price", async () => {
    await expect(scaffold("0", "STX")).rejects.toThrow("is zero");
  });

  it("refuses more decimals than the token has", async () => {
    await expect(scaffold("0.000000001", "sBTC")).rejects.toThrow("more than 8 decimals");
  });

  it("refuses text that is not a number", async () => {
    await expect(scaffold("1e-3", "STX")).rejects.toThrow("not a decimal number");
  });

  it("keeps a description on one comment line, whatever line terminator it carries", () => {
    for (const t of ["\n", "\r", "\u2028", "\u2029"]) {
      expect(commentText(`a${t}process.exit()`)).toBe("a process.exit()");
    }
  });
});
