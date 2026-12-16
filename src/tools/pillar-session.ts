
// Pillar MCP Tools - Handoff model
// MCP creates intent → Opens frontend → Frontend handles signing → MCP polls for result
import { getPillarApi } from "../services/pillar-api.service.js";
import { execFile } from "child_process";
import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";

export const PILLAR_FRONTEND_URL = "https://pillarbtc.com";
export const POLL_INTERVAL_MS = 3000;
export const POLL_TIMEOUT_MS = parseInt(process.env.PILLAR_POLL_TIMEOUT_MS || "300000", 10); // 5 minutes default
export const MCP_DEFAULT_REFERRAL = process.env.PILLAR_DEFAULT_REFERRAL || "SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.beta-v2-wallet";
export const SESSION_FILE = path.join(os.homedir(), ".aibtc", "pillar-session.json");

// Session management
export interface PillarSession {
  walletAddress: string;
  walletName?: string;
  connectedAt: number;
}

export async function ensureDir(filePath: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
}

export async function loadSession(): Promise<PillarSession | null> {
  try {
    const data = await fs.readFile(SESSION_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    // File doesn't exist or parse error
  }
  return null;
}

export async function saveSession(session: PillarSession): Promise<void> {
  await ensureDir(SESSION_FILE);
  await fs.writeFile(SESSION_FILE, JSON.stringify(session, null, 2));
}

export async function clearSession(): Promise<void> {
  try {
    await fs.unlink(SESSION_FILE);
  } catch {
    // File doesn't exist
  }
}

// Open URL in default browser (cross-platform)
export function openBrowser(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return Promise.reject(new Error(`Refusing to open non-HTTP URL: ${parsed.protocol}`));
  }
  const href = parsed.href;
  const [bin, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [href]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", href]]
        : ["xdg-open", [href]];

  return new Promise((resolve, reject) => {
    execFile(bin, args, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

// Poll for operation status
export async function pollOperationStatus(
  opId: string,
  timeoutMs: number = POLL_TIMEOUT_MS
): Promise<{ status: string; txId?: string; walletAddress?: string; walletName?: string; error?: string }> {
  const api = getPillarApi();
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    try {
      const result = await api.get<{
        status: string;
        txId?: string;
        walletAddress?: string;
        walletName?: string;
        error?: string;
      }>(`/api/mcp/op-status/${opId}`);

      if (result.status === "completed") {
        return result;
      }

      if (result.status === "failed" || result.status === "cancelled") {
        return result;
      }

      // Still pending, wait and retry
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    } catch (error) {
      // API error, wait and retry
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  return { status: "timeout", error: "Operation timed out waiting for completion" };
}
