import { confirmedTxResponse } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";

// Jingswap Auction MCP Tools
// Query + deposit/cancel tools for sBTC blind auctions on Stacks.
// Markets: sbtc-stx (SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.sbtc-stx-jing)
//          sbtc-usdcx (SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.sbtc-usdcx-jing)
import { z } from "zod";
import { uintCV, bufferCV, contractPrincipalCV, principalCV, deserializeCV, PostConditionMode, Pc, type ClarityValue } from "@stacks/transactions";
import { getHiroApi } from "../services/hiro-api.js";
import { simplifyCV } from "../services/legion.service.js";
import { getAccount, NETWORK } from "../services/x402.service.js";
import { callContract } from "../transactions/builder.js";
import { getExplorerTxUrl } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { stacksPrincipalSchema, principalPathSegment } from "../utils/stacks-address.js";

const JINGSWAP_API =
  process.env.JINGSWAP_API_URL || "https://faktory-dao-backend.vercel.app";
// Public default key: rate-limited per IP on the backend, same model as Hiro's public API tier.
// Set JINGSWAP_API_KEY env var for higher limits.
const JINGSWAP_API_KEY =
  process.env.JINGSWAP_API_KEY || "jc_b058d7f2e0976bd4ee34be3e5c7ba7ebe45289c55d3f5e45f666ebc14b7ebfd0";

// ── Market Configuration ─────────────────────────────────────────────

interface MarketConfig {
  contractName: string;
  tokenBSymbol: string;
  tokenBDecimals: number;
  tokenBContract?: string;  // undefined = native STX
  tokenBAsset?: string;
  depositFn: string;        // "deposit-stx" | "deposit-usdcx"
  cancelFn: string;         // "cancel-stx-deposit" | "cancel-usdcx-deposit"
  priceUnit: string;        // "STX/BTC" | "USDCx/BTC"
}

const MARKETS: Record<string, MarketConfig> = {
  "sbtc-stx": {
    contractName: "sbtc-stx-jing",
    tokenBSymbol: "STX",
    tokenBDecimals: 6,
    depositFn: "deposit-stx",
    cancelFn: "cancel-stx-deposit",
    priceUnit: "STX/BTC",
  },
  "sbtc-usdcx": {
    contractName: "sbtc-usdcx-jing",
    tokenBSymbol: "USDCx",
    tokenBDecimals: 6,
    tokenBContract: "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx",
    tokenBAsset: "usdcx-token",
    depositFn: "deposit-usdcx",
    cancelFn: "cancel-usdcx-deposit",
    priceUnit: "USDCx/BTC",
  },
};

const DEFAULT_MARKET = "sbtc-stx";

function getMarket(market?: string): MarketConfig {
  const key = market || DEFAULT_MARKET;
  const config = Object.hasOwn(MARKETS, key) ? MARKETS[key] : undefined;
  if (!config) throw new Error(`Unknown market "${key}". Available: ${Object.keys(MARKETS).join(", ")}`);
  return config;
}

function apiContractParam(market: MarketConfig): string {
  return market.contractName === "sbtc-stx-jing" ? "" : `?contract=${market.contractName}`;
}

/**
 * Expand a number's shortest round-trip string, which may use exponent
 * notation ("9.9e-7", "1e+21"), into plain decimal digits without rounding.
 */
function numberToPlainDecimal(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Invalid amount: ${n}`);
  const s = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(s);
  if (!m) return s;
  const [, sign, intPart, fracPart = "", expStr] = m;
  const digits = intPart + fracPart;
  const point = intPart.length + Number(expStr);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * Convert a human-unit decimal amount into integer base units using exact
 * string decimal parsing rather than IEEE-754 float multiplication + Math.floor.
 * Digits past `decimals` are truncated. Only non-negative plain decimals are
 * accepted.
 */
export function humanToBaseUnits(amount: number | string, decimals: number): bigint {
  const raw = typeof amount === "number" ? numberToPlainDecimal(amount) : amount.trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid amount "${amount}": expected a non-negative decimal number`);
  }
  const [whole, frac = ""] = raw.split(".");
  const paddedFrac = frac.padEnd(decimals, "0").slice(0, decimals);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(paddedFrac || "0");
}

const MAX_JINGSWAP_REDIRECTS = 5;

/**
 * GET with redirects followed by hand: fetch only drops Authorization, Cookie
 * and Proxy-Authorization on a cross-origin redirect, so it would forward
 * x-api-key to whatever host the response names. The key is sent only while
 * the URL stays on the API's origin.
 */
async function jingswapFetch(path: string): Promise<Response> {
  const apiOrigin = new URL(JINGSWAP_API).origin;
  let url = new URL(`${JINGSWAP_API}${path}`);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url, {
      headers: url.origin === apiOrigin ? { "x-api-key": JINGSWAP_API_KEY } : {},
      redirect: "manual",
    });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return res;
    if (hop >= MAX_JINGSWAP_REDIRECTS) {
      throw new Error(`Jingswap API: more than ${MAX_JINGSWAP_REDIRECTS} redirects`);
    }
    url = new URL(location, url);
  }
}

async function jingswapGet(path: string): Promise<any> {
  const res = await jingswapFetch(path);
  if (!res.ok) throw new Error(`Jingswap API ${res.status}: ${await res.text()}`);
  const json = await res.json();
  if (!json.success) throw new Error(json.message || "API returned failure");
  return json.data;
}

export function registerJingswapTools(server: McpServer): void {
  // ── Cycle State ──────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_cycle_state",
    {
      description:
        "Get the current Jingswap auction cycle state including phase (deposit/buffer/settle), " +
        "blocks elapsed, cycle totals (token B + sBTC deposited), and minimum deposit requirements. " +
        "Use this to understand where the auction currently stands.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const data = await jingswapGet(`/api/auction/cycle-state${apiContractParam(m)}`);
        return createJsonResponse({
          ...data,
          market: market || DEFAULT_MARKET,
          _hint: {
            phases: "0=deposit (open for deposits, min 150 blocks), 1=buffer (30 blocks ~1 min, no actions), 2=settle (call settle-with-refresh)",
            blockTime: "Stacks blocks average ~2 seconds each (Nakamoto)",
            depositMinBlocks: "150 blocks (~5 minutes) before deposits can be closed",
            bufferBlocks: "30 blocks (~1 minute) after close before settlement is possible",
            tokenBUnits: `micro-${m.tokenBSymbol} (÷1e${m.tokenBDecimals} for ${m.tokenBSymbol})`,
            sbtcUnits: "satoshis (÷1e8 for sBTC)",
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Depositors ───────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_depositors",
    {
      description:
        "Get the list of token B and sBTC depositors for a specific auction cycle. " +
        "Returns arrays of Stacks addresses on each side. Max 50 depositors per side.",
      inputSchema: z.object({
        cycle: z.number().int().nonnegative().describe("Cycle number to query"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ cycle, market }) => {
      try {
        const m = getMarket(market);
        const data = await jingswapGet(`/api/auction/depositors/${cycle}${apiContractParam(m)}`);
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── User Deposit ─────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_user_deposit",
    {
      description:
        "Get a specific user's deposit amounts (token B and sBTC) for a given auction cycle.",
      inputSchema: z.object({
        cycle: z.number().int().nonnegative().describe("Cycle number"),
        address: stacksPrincipalSchema.describe("Stacks address or contract principal of the depositor"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ cycle, address, market }) => {
      try {
        const m = getMarket(market);
        // The address goes into the API path (the request carries x-api-key): validated in
        // the schema and again by principalPathSegment.
        const data = await jingswapGet(`/api/auction/deposit/${cycle}/${principalPathSegment(address)}${apiContractParam(m)}`);
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Settlement ───────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_settlement",
    {
      description:
        "Get settlement details for a completed auction cycle. Returns clearing price, " +
        "amounts cleared, fees, and the block height at which settlement occurred. " +
        "Returns null settlement if the cycle hasn't been settled yet.",
      inputSchema: z.object({
        cycle: z.number().int().nonnegative().describe("Cycle number to query"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ cycle, market }) => {
      try {
        const m = getMarket(market);
        const data = await jingswapGet(`/api/auction/settlement/${cycle}${apiContractParam(m)}`);
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Cycles History ───────────────────────────────────────────

  server.registerTool(
    "jingswap_get_cycles_history",
    {
      description:
        "Get the full history of all auction cycles from cycle 0 to the current cycle. " +
        "Each entry includes settlement data (if settled) and cycle totals. " +
        "Useful for analyzing historical auction performance and volume.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const data = await jingswapGet(`/api/auction/cycles-history${apiContractParam(m)}`);
        return createJsonResponse(data);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── User Activity ────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_user_activity",
    {
      description:
        "Get a user's auction activity history — deposits, cancellations, fills, and settlements. " +
        "Indexed from on-chain contract events.",
      inputSchema: z.object({
        address: stacksPrincipalSchema.describe("Stacks address or contract principal to query"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ address, market }) => {
      try {
        const m = getMarket(market);
        const data = await jingswapGet(`/api/auction/activity/${principalPathSegment(address)}${apiContractParam(m)}`);
        return createJsonResponse({
          ...data,
          market: market || DEFAULT_MARKET,
          _hint: {
            "distribute-tokenB-depositor": `${m.tokenBSymbol} amount = unswapped ${m.tokenBSymbol} rolled to next cycle, sbtcAmount = sBTC received from swap`,
            "distribute-sbtc-depositor": `sbtcAmount = unswapped sats rolled to next cycle, ${m.tokenBSymbol} amount = ${m.tokenBSymbol} received from swap`,
            "refund-tokenB": "deposit rejected (e.g. duplicate or below minimum)",
            "refund-sbtc": "deposit rejected (e.g. duplicate or below minimum)",
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Deposit STX ─────────────────────────────────────────────

  const JINGSWAP_CONTRACT_ADDRESS = "SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22";
  const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";

  /** Read-only call on the market contract, simplified to plain JS (uints as strings). */
  async function readJing(market: MarketConfig, fn: string, args: ClarityValue[] = []): Promise<unknown> {
    const contractId = `${JINGSWAP_CONTRACT_ADDRESS}.${market.contractName}`;
    const res = await getHiroApi(NETWORK).callReadOnlyFunction(contractId, fn, args, JINGSWAP_CONTRACT_ADDRESS);
    if (!res.okay || !res.result) {
      throw new Error(`${contractId}::${fn} failed: ${res.cause ?? "no result"}`);
    }
    const hex = res.result.startsWith("0x") ? res.result.slice(2) : res.result;
    return simplifyCV(deserializeCV(Buffer.from(hex, "hex")));
  }

  /**
   * The caller's deposit in the current cycle, read from the contract. The cancel
   * functions abort with ERR_NOTHING_TO_WITHDRAW (u1008) when it is zero, which
   * still costs the fee, so refuse before signing.
   */
  async function assertHasDeposit(market: MarketConfig, side: "sbtc" | "tokenB", caller: string): Promise<void> {
    const cycle = String(await readJing(market, "get-current-cycle"));
    const fn = side === "sbtc"
      ? "get-sbtc-deposit"
      : `get-${market.tokenBSymbol.toLowerCase()}-deposit`;
    const amount = BigInt(String(await readJing(market, fn, [uintCV(BigInt(cycle)), principalCV(caller)])));
    if (amount === 0n) {
      const symbol = side === "sbtc" ? "sBTC" : market.tokenBSymbol;
      throw new Error(
        `${caller} has no ${symbol} deposit in cycle ${cycle} of ${market.contractName} (${fn} returned u0); ` +
        `the contract would abort with ERR_NOTHING_TO_WITHDRAW (u1008).`
      );
    }
  }

  /**
   * Phase, cycle and elapsed blocks read from the contract the write tools sign
   * against. The API's default sbtc-stx market describes sbtc-stx-jing-v2, a
   * different contract, so its cycle state cannot gate a call to this one.
   */
  async function chainCycleState(market: MarketConfig): Promise<{ phase: number; currentCycle: number; blocksElapsed: number }> {
    const [phase, cycle, elapsed] = await Promise.all([
      readJing(market, "get-cycle-phase"),
      readJing(market, "get-current-cycle"),
      readJing(market, "get-blocks-elapsed"),
    ]);
    return { phase: Number(phase), currentCycle: Number(cycle), blocksElapsed: Number(elapsed) };
  }

  /** deposit-stx, deposit-sbtc and cancel-cycle abort with ERR_PAUSED (u1010) while the owner has paused the contract. */
  async function assertNotPaused(market: MarketConfig): Promise<void> {
    const contractId = `${JINGSWAP_CONTRACT_ADDRESS}.${market.contractName}`;
    const { data } = await getHiroApi(NETWORK).getDataVar(contractId, "paused");
    const hex = data.startsWith("0x") ? data.slice(2) : data;
    if (simplifyCV(deserializeCV(Buffer.from(hex, "hex"))) === true) {
      throw new Error(
        `${contractId} is paused (data var paused = true); the contract would abort with ERR_PAUSED (u1010).`
      );
    }
  }

  async function assertDepositPhase(market: MarketConfig): Promise<void> {
    const data = await chainCycleState(market);
    if (data.phase !== 0) {
      const phaseNames = ["deposit", "buffer", "settle"];
      throw new Error(
        `Cannot deposit/cancel — auction is in ${phaseNames[data.phase] || "unknown"} phase (must be in deposit phase)`
      );
    }
  }

  server.registerTool(
    "jingswap_deposit_stx",
    {
      description:
        "Deposit the token-B side (STX or USDCx depending on market) into the current Jingswap auction cycle. " +
        "Only works during the deposit phase. Amount is in human units (e.g. 10 for 10 STX, or 10 for 10 USDCx).",
      inputSchema: z.object({
        amount: z.number().positive().describe("Amount of token B to deposit (human units)"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ amount, market }) => {
      try {
        const m = getMarket(market);
        await assertNotPaused(m);
        await assertDepositPhase(m);
        const account = await getAccount();
        const micro = humanToBaseUnits(amount, m.tokenBDecimals);
        if (micro === 0n) {
          throw new Error(
            `Amount ${amount} ${m.tokenBSymbol} is below the smallest unit (1e-${m.tokenBDecimals}); nothing to deposit`
          );
        }

        let postConditions;
        if (!m.tokenBContract) {
          // Native STX
          postConditions = [Pc.principal(account.address).willSendEq(micro).ustx()];
        } else {
          // FT (e.g. USDCx)
          postConditions = [
            Pc.principal(account.address)
              .willSendEq(micro)
              .ft(m.tokenBContract as `${string}.${string}`, m.tokenBAsset!),
          ];
        }

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: m.depositFn,
          functionArgs: [uintCV(micro)],
          postConditionMode: PostConditionMode.Deny,
          postConditions,
        });

        return await confirmedTxResponse(result.txid, {
          action: m.depositFn,
          amount: `${amount} ${m.tokenBSymbol}`,
          market: market || DEFAULT_MARKET,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Deposit sBTC ────────────────────────────────────────────

  server.registerTool(
    "jingswap_deposit_sbtc",
    {
      description:
        "Deposit sBTC into the current Jingswap auction cycle. " +
        "Only works during the deposit phase. Amount is in satoshis (e.g. 1000 for 1000 sats). " +
        "Works the same for both sbtc-stx and sbtc-usdcx markets.",
      inputSchema: z.object({
        amount: z.number().int().positive().describe("Amount of sBTC in satoshis"),
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ amount, market }) => {
      try {
        const m = getMarket(market);
        await assertNotPaused(m);
        await assertDepositPhase(m);
        const account = await getAccount();
        const sats = BigInt(amount);

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "deposit-sbtc",
          functionArgs: [uintCV(sats)],
          postConditionMode: PostConditionMode.Deny,
          postConditions: [
            Pc.principal(account.address)
              .willSendEq(sats)
              .ft(SBTC_CONTRACT as `${string}.${string}`, "sbtc-token"),
          ],
        });

        return await confirmedTxResponse(result.txid, {
          action: "deposit-sbtc",
          amount: `${amount} sats`,
          market: market || DEFAULT_MARKET,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Cancel STX Deposit ──────────────────────────────────────

  server.registerTool(
    "jingswap_cancel_stx",
    {
      description:
        "Cancel your token-B deposit (STX or USDCx depending on market) from the current Jingswap auction cycle " +
        "and get a full refund. Only works during the deposit phase.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        await assertDepositPhase(m);
        const account = await getAccount();
        await assertHasDeposit(m, "tokenB", account.address);

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: m.cancelFn,
          functionArgs: [],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (refund).
          callerSpendCaps: { ustx: 0n, sats: 0n },
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: m.cancelFn,
          market: market || DEFAULT_MARKET,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Cancel sBTC Deposit ─────────────────────────────────────

  server.registerTool(
    "jingswap_cancel_sbtc",
    {
      description:
        "Cancel your sBTC deposit from the current Jingswap auction cycle and get a full refund. " +
        "Only works during the deposit phase. Works the same for both markets.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        await assertDepositPhase(m);
        const account = await getAccount();
        await assertHasDeposit(m, "sbtc", account.address);

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "cancel-sbtc-deposit",
          functionArgs: [],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (refund).
          callerSpendCaps: { ustx: 0n, sats: 0n },
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: "cancel-sbtc-deposit",
          market: market || DEFAULT_MARKET,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Close Deposits ───────────────────────────────────────────

  server.registerTool(
    "jingswap_close_deposits",
    {
      description:
        "Close the deposit phase of the current Jingswap auction cycle. " +
        "Before calling, check jingswap_get_cycle_state to verify: phase is 0 (deposit), " +
        "blocksElapsed >= 150 (DEPOSIT_MIN_BLOCKS), and both sides meet minimums. " +
        "Anyone can call this. Transitions to buffer phase.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const data = await chainCycleState(m);
        if (data.phase !== 0) {
          throw new Error("Cannot close deposits — auction is not in deposit phase");
        }
        // close-deposits aborts with ERR_CLOSE_TOO_EARLY (u1015) before 150 blocks and
        // ERR_NOTHING_TO_SETTLE (u1012) when either side is under its minimum; both
        // still cost the fee, so read the same values from the contract first.
        const elapsed = BigInt(String(await readJing(m, "get-blocks-elapsed")));
        if (elapsed < 150n) {
          throw new Error(
            `${m.contractName}: ${elapsed} blocks elapsed, close-deposits needs 150 (DEPOSIT_MIN_BLOCKS); ` +
            `the contract would abort with ERR_CLOSE_TOO_EARLY (u1015).`
          );
        }
        const cycleNow = String(await readJing(m, "get-current-cycle"));
        const totals = (await readJing(m, "get-cycle-totals", [uintCV(BigInt(cycleNow))])) as Record<string, string>;
        const mins = (await readJing(m, "get-min-deposits")) as Record<string, string>;
        const short = Object.keys(mins)
          .map((k) => ({ min: k, total: `total-${k.slice("min-".length)}` }))
          .filter(({ min, total }) => BigInt(totals[total]) < BigInt(mins[min]))
          .map(({ min, total }) => `${total} ${totals[total]} < ${min} ${mins[min]}`);
        if (short.length > 0) {
          throw new Error(
            `${m.contractName} cycle ${cycleNow}: ${short.join(", ")}; ` +
            `the contract would abort with ERR_NOTHING_TO_SETTLE (u1012).`
          );
        }
        const account = await getAccount();

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "close-deposits",
          functionArgs: [],
          postConditionMode: PostConditionMode.Deny,
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: "close-deposits",
          market: market || DEFAULT_MARKET,
          cycle: data.currentCycle,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Settle (stored prices) ──────────────────────────────────

  server.registerTool(
    "jingswap_settle",
    {
      description:
        "Settle the current auction cycle using stored Pyth oracle prices (free). " +
        "WARNING: This will almost always fail because stored prices go stale quickly. " +
        "Prefer jingswap_settle_with_refresh instead — it fetches fresh prices and is much more reliable. " +
        "Only works after deposits have been closed (buffer/settle phase).",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const data = await chainCycleState(m);
        if (data.phase === 0) {
          throw new Error("Cannot settle — auction is still in deposit phase. Close deposits first.");
        }
        if (data.phase === 1) {
          const BUFFER_BLOCKS = 30;
          const blocksIntoBuffer = data.blocksElapsed - 150;
          const blocksRemaining = Math.max(0, BUFFER_BLOCKS - blocksIntoBuffer);
          throw new Error(
            `Cannot settle — auction is in buffer phase. Wait ${blocksRemaining} more blocks (~${blocksRemaining * 2}s) before settling.`
          );
        }
        const account = await getAccount();

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "settle",
          functionArgs: [],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (distributes to depositors).
          callerSpendCaps: { ustx: 0n, sats: 0n },
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: "settle",
          market: market || DEFAULT_MARKET,
          cycle: data.currentCycle,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Settle with Refresh (fresh Pyth VAAs) ───────────────────

  const PYTH_CONTRACTS = {
    storage: { address: "SP1CGXWEAMG6P6FT04W66NVGJ7PQWMDAC19R7PJ0Y", name: "pyth-storage-v4" },
    decoder: { address: "SP1CGXWEAMG6P6FT04W66NVGJ7PQWMDAC19R7PJ0Y", name: "pyth-pnau-decoder-v3" },
    wormhole: { address: "SP1CGXWEAMG6P6FT04W66NVGJ7PQWMDAC19R7PJ0Y", name: "wormhole-core-v4" },
  };

  server.registerTool(
    "jingswap_settle_with_refresh",
    {
      description:
        "Settle the current auction cycle by first refreshing Pyth oracle prices with fresh VAAs. " +
        "This is the recommended settlement method — stored prices are almost always stale. " +
        "Costs ~2 µSTX for the Pyth update. Automatically fetches fresh VAAs from the backend. " +
        "Settlement distributes funds to all depositors so post conditions are in Allow mode. " +
        "There is no guarantee settlement succeeds (e.g. if oracle update fails), but this is " +
        "the most reliable path. Only works after deposits have been closed (buffer/settle phase).",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const data = await chainCycleState(m);
        if (data.phase === 0) {
          throw new Error("Cannot settle — auction is still in deposit phase. Close deposits first.");
        }
        if (data.phase === 1) {
          const BUFFER_BLOCKS = 30;
          const blocksIntoBuffer = data.blocksElapsed - 150;
          const blocksRemaining = Math.max(0, BUFFER_BLOCKS - blocksIntoBuffer);
          throw new Error(
            `Cannot settle — auction is in buffer phase. Wait ${blocksRemaining} more blocks (~${blocksRemaining * 2}s) before settling.`
          );
        }

        // Fetch fresh Pyth VAAs from backend
        const vaas = await jingswapGet("/api/auction/pyth-vaas");
        const btcVaaBuffer = bufferCV(Buffer.from(vaas.btcVaaHex, "hex"));
        const stxVaaBuffer = bufferCV(Buffer.from(vaas.stxVaaHex, "hex"));

        const account = await getAccount();

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "settle-with-refresh",
          functionArgs: [
            btcVaaBuffer,
            stxVaaBuffer,
            contractPrincipalCV(PYTH_CONTRACTS.storage.address, PYTH_CONTRACTS.storage.name),
            contractPrincipalCV(PYTH_CONTRACTS.decoder.address, PYTH_CONTRACTS.decoder.name),
            contractPrincipalCV(PYTH_CONTRACTS.wormhole.address, PYTH_CONTRACTS.wormhole.name),
          ],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (the Pyth update fee is ~2 uSTX; 0.001 STX bounds it).
          callerSpendCaps: { ustx: 1_000n, sats: 0n },
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: "settle-with-refresh",
          market: market || DEFAULT_MARKET,
          cycle: data.currentCycle,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Cancel Cycle ─────────────────────────────────────────────

  server.registerTool(
    "jingswap_cancel_cycle",
    {
      description:
        "Cancel the current auction cycle if settlement has failed for too long. " +
        "Can only be called 530 blocks (~17.5 min) after deposits were closed " +
        "(BUFFER_BLOCKS 30 + CANCEL_THRESHOLD 500). " +
        "Rolls all deposits into the next cycle — no refunds, users can withdraw " +
        "individually during the next deposit phase. This is the safety valve.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        await assertNotPaused(m);
        const data = await chainCycleState(m);
        if (data.phase === 0) {
          throw new Error("Cannot cancel cycle — auction is still in deposit phase");
        }
        const account = await getAccount();

        const result = await callContract(account, {
          contractAddress: JINGSWAP_CONTRACT_ADDRESS,
          contractName: m.contractName,
          functionName: "cancel-cycle",
          functionArgs: [],
          postConditionMode: PostConditionMode.Allow,
          // Caller spend caps (refunds depositors).
          callerSpendCaps: { ustx: 0n, sats: 0n },
          postConditions: [],
        });

        return await confirmedTxResponse(result.txid, {
          action: "cancel-cycle",
          market: market || DEFAULT_MARKET,
          cycle: data.currentCycle,
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ── Oracle Prices ────────────────────────────────────────────

  server.registerTool(
    "jingswap_get_prices",
    {
      description:
        "Get current oracle and DEX prices used by the Jingswap auction. " +
        "Returns Pyth oracle prices (BTC/USD, STX/USD with confidence and freshness), " +
        "on-chain DEX prices (XYK pool with TVL, DLMM), and the derived price ratio.",
      inputSchema: z.object({
        market: z.string().optional().describe('Market: "sbtc-stx" (default) or "sbtc-usdcx"'),
      }),
    },
    async ({ market }) => {
      try {
        const m = getMarket(market);
        const [pyth, dex] = await Promise.all([
          jingswapGet(`/api/auction/pyth-prices${apiContractParam(m)}`),
          jingswapGet(`/api/auction/dex-price${apiContractParam(m)}`),
        ]);
        // Compute human-readable STX/BTC prices
        const xykStxPerBtc =
          dex.xykBalances && dex.xykBalances.xBalance > 0
            ? (dex.xykBalances.yBalance / dex.xykBalances.xBalance / 1e6) * 1e8
            : null;
        // dlmmPrice is fixed-point: multiply by 1e-10 to get STX/BTC ratio, then invert
        const dlmmStxPerBtc =
          dex.dlmmPrice && dex.dlmmPrice > 0
            ? Math.round((1 / (dex.dlmmPrice * 1e-10)) * 100) / 100
            : null;
        return createJsonResponse({
          market: market || DEFAULT_MARKET,
          pyth,
          dex: {
            ...dex,
            xykStxPerBtc: xykStxPerBtc ? Math.round(xykStxPerBtc * 100) / 100 : null,
            dlmmStxPerBtc,
          },
          _hint: {
            xykStxPerBtc: `${m.tokenBSymbol} per BTC from XYK pool`,
            dlmmStxPerBtc: `${m.tokenBSymbol} per BTC from DLMM pool`,
            xykPrice: `Raw contract value — use xykStxPerBtc instead`,
            dlmmPrice: `Raw fixed-point (x1e-10 = ${m.priceUnit} ratio) — use dlmmStxPerBtc instead`,
            xBalance: "sBTC in sats (÷1e8 for BTC)",
            yBalance: `${m.tokenBSymbol} in micro-units (÷1e${m.tokenBDecimals} for ${m.tokenBSymbol})`,
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
