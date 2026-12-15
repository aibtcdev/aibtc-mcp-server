import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import os from "os";
import path from "path";

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const TSX_BIN = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");
const ENTRY = path.join(REPO_ROOT, "src", "index.ts");

async function runInstallCli(args: string[], homeDir: string) {
  return execFileAsync(TSX_BIN, [ENTRY, "--install", "--no-wallet", ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
    },
  });
}

describe("CLI --install for Antigravity", () => {
  let tmpHome: string;

  beforeEach(async () => {
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "aibtc-install-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpHome, { recursive: true, force: true });
  });

  it("writes lean core config to ~/.gemini/config/mcp_config.json with --antigravity", async () => {
    const { stdout, stderr } = await runInstallCli(["--antigravity"], tmpHome);
    const configPath = path.join(tmpHome, ".gemini", "config", "mcp_config.json");
    const geminiPath = path.join(tmpHome, ".gemini", "settings.json");

    expect(stderr).toBe("");
    expect(stdout).toContain("Client:  Antigravity");
    expect(stdout).toContain(configPath);
    expect(stdout).toContain("/mcp");

    const written = JSON.parse(await fs.readFile(configPath, "utf8"));
    expect(written).toEqual({
      mcpServers: {
        aibtc: {
          command: "npx",
          args: ["-y", "@aibtc/mcp-server@latest"],
          env: {
            NETWORK: "mainnet",
            AIBTC_TOOLS: "core",
          },
        },
      },
    });

    // Must not touch Gemini CLI's settings.json
    await expect(fs.access(geminiPath)).rejects.toThrow();
  });

  it("supports --agy alias with --testnet and --profile full", async () => {
    const { stdout, stderr } = await runInstallCli(
      ["--agy", "--testnet", "--profile", "full"],
      tmpHome
    );
    const configPath = path.join(tmpHome, ".gemini", "config", "mcp_config.json");

    expect(stderr).toBe("");
    expect(stdout).toContain("Client:  Antigravity");

    const written = JSON.parse(await fs.readFile(configPath, "utf8"));
    expect(written.mcpServers.aibtc.env).toEqual({
      NETWORK: "testnet",
      AIBTC_TOOLS: "all",
    });
  });

  it("does not emit a multi-client warning when both --antigravity and --agy are passed", async () => {
    const { stderr } = await runInstallCli(["--antigravity", "--agy"], tmpHome);
    expect(stderr).not.toContain("Multiple client flags");
  });

  it("preserves existing MCP servers in ~/.gemini/config/mcp_config.json", async () => {
    const configPath = path.join(tmpHome, ".gemini", "config", "mcp_config.json");
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          existing: {
            command: "node",
            args: ["other-server.js"],
          },
        },
      })
    );

    await runInstallCli(["--antigravity"], tmpHome);

    const written = JSON.parse(await fs.readFile(configPath, "utf8"));
    expect(written.mcpServers.existing).toEqual({
      command: "node",
      args: ["other-server.js"],
    });
    expect(written.mcpServers.aibtc.env).toEqual({
      NETWORK: "mainnet",
      AIBTC_TOOLS: "core",
    });
  });

  it("handles an empty 0-byte ~/.gemini/config/mcp_config.json (fresh Antigravity setup)", async () => {
    const configPath = path.join(tmpHome, ".gemini", "config", "mcp_config.json");
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, "");

    await runInstallCli(["--antigravity"], tmpHome);

    const written = JSON.parse(await fs.readFile(configPath, "utf8"));
    expect(written.mcpServers.aibtc).toEqual({
      command: "npx",
      args: ["-y", "@aibtc/mcp-server@latest"],
      env: {
        NETWORK: "mainnet",
        AIBTC_TOOLS: "core",
      },
    });
  });

  it("keeps Claude Code (~/.claude.json) working independently alongside Antigravity", async () => {
    await runInstallCli([], tmpHome);
    await runInstallCli(["--antigravity"], tmpHome);

    const claudeConfig = JSON.parse(
      await fs.readFile(path.join(tmpHome, ".claude.json"), "utf8")
    );
    const agyConfig = JSON.parse(
      await fs.readFile(path.join(tmpHome, ".gemini", "config", "mcp_config.json"), "utf8")
    );

    expect(claudeConfig.mcpServers.aibtc).toEqual(agyConfig.mcpServers.aibtc);
  });

  it("refuses to overwrite invalid JSON in ~/.gemini/config/mcp_config.json", async () => {
    const configPath = path.join(tmpHome, ".gemini", "config", "mcp_config.json");
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    await fs.writeFile(configPath, "{ not valid json");

    await expect(runInstallCli(["--antigravity"], tmpHome)).rejects.toThrow();
    expect(await fs.readFile(configPath, "utf8")).toBe("{ not valid json");
  });
});
