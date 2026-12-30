/**
 * Bitflow quote engine v2 client (`/quotes/v2`), the routing API Bitflow's
 * docs point integrators at (https://docs.bitflow.finance, "HODLMM API
 * Documentation (v2)"). The legacy `/getAllRoutes` endpoint the core SDK reads
 * returns no routes for STX or sBTC, so quotes, routes, swap targets and swaps
 * go through this engine. Public, no API key.
 *
 * Every failure is thrown with the API's own `error` / `detail` / `error_code`.
 */

import {
  Pc,
  boolCV,
  intCV,
  listCV,
  noneCV,
  principalCV,
  someCV,
  tupleCV,
  uintCV,
  type ClarityValue,
  type PostCondition,
} from "@stacks/transactions";
import { BITFLOW_QUOTES_API } from "../config/contracts.js";

export const BITFLOW_STX_TOKEN = "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.token-stx-v-1-2";

export interface BitflowV2Token {
  contract_address: string;
  symbol: string;
  name: string;
  decimals: number;
}

export interface BitflowV2Pair {
  output_token: string;
  output_token_symbol: string;
  output_token_name: string;
  output_token_decimals: number;
  pools_id: string[];
  amm_types: string[];
}

export interface BitflowV2Hop {
  pool_id: string;
  amm_type: string;
  function_name: string;
  fee_bps: number;
  x_token_trait: string;
  y_token_trait: string;
  [key: string]: unknown;
}

export interface BitflowV2Route {
  success: boolean;
  amount_out: string;
  min_amount_out: string;
  slippage_tolerance: number;
  route_path: string[];
  execution_path: BitflowV2Hop[];
  fee: string;
  price_impact_bps: number;
  error: string | null;
  input_token_decimals: number;
  output_token_decimals: number;
  execution_details: { hop_amm_types: string[]; total_hops: number; strategy: string };
  executable: boolean;
  reject_reason?: string;
  agg_buildable?: boolean;
  snapshot_height?: number;
}

export interface BitflowV2Quote extends BitflowV2Route {
  best_executable: BitflowV2Route | null;
}

export interface BitflowV2MultiQuote {
  success: boolean;
  routes: BitflowV2Route[];
  best_route_index: number;
}

interface TypedValue {
  type: string;
  value: unknown;
}

export interface BitflowV2PostCondition {
  amount: string;
  sender_address: string;
  condition_code: string;
  token_contract: string;
  token_asset_name: string;
  post_condition_type: string;
}

export interface BitflowV2SwapParams {
  success: boolean;
  swap_contract: string;
  function_name: string;
  swap_parameters_typed: TypedValue[];
  post_conditions: BitflowV2PostCondition[];
  total_hops: number;
  slippage_tolerance: number;
}

/** ABI type as returned by `/v2/contracts/interface`. */
export type AbiType = string | Record<string, unknown>;

export interface AbiFunction {
  name: string;
  args: Array<{ name: string; type: AbiType }>;
}

async function quotesRequest<T extends object>(path: string, body?: unknown): Promise<T> {
  const method = body === undefined ? "GET" : "POST";
  const endpoint = `Bitflow ${method} /quotes/v2${path.split("?")[0]}`;
  const res = await fetch(`${BITFLOW_QUOTES_API}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> | undefined;
  try {
    const value: unknown = text ? JSON.parse(text) : undefined;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = undefined;
  }
  if (!res.ok) {
    const parts = [parsed?.error, parsed?.detail].filter(
      (s): s is string => typeof s === "string" && s.length > 0
    );
    const code = typeof parsed?.error_code === "string" ? ` (${parsed.error_code})` : "";
    throw new Error(
      `${endpoint} failed (HTTP ${res.status}): ${parts.length ? parts.join(": ") + code : text.slice(0, 500) || res.statusText}`
    );
  }
  if (!parsed) {
    throw new Error(`${endpoint} returned a body that is not a JSON object (HTTP ${res.status}): ${text.slice(0, 500)}`);
  }
  if (parsed.success === false) {
    throw new Error(`${endpoint} returned success=false: ${typeof parsed.error === "string" ? parsed.error : text.slice(0, 500)}`);
  }
  return parsed as T;
}

function requireArray<T>(value: unknown, what: string): T[] {
  if (!Array.isArray(value)) {
    throw new Error(`Bitflow returned no ${what} array: ${JSON.stringify(value)?.slice(0, 300)}`);
  }
  return value as T[];
}

let tokenCache: { at: number; tokens: BitflowV2Token[] } | null = null;
const TOKEN_CACHE_MS = 10 * 60 * 1000;

export async function getQuoteTokens(): Promise<BitflowV2Token[]> {
  if (tokenCache && Date.now() - tokenCache.at < TOKEN_CACHE_MS) return tokenCache.tokens;
  const data = await quotesRequest<{ tokens: unknown }>("/tokens");
  const tokens = requireArray<BitflowV2Token>(data.tokens, "tokens");
  tokenCache = { at: Date.now(), tokens };
  return tokens;
}

export async function getSwapPairs(inputToken: string): Promise<BitflowV2Pair[]> {
  const data = await quotesRequest<{ pairs: unknown }>(
    `/pairs?input_token=${encodeURIComponent(inputToken)}`
  );
  return requireArray<BitflowV2Pair>(data.pairs, "pairs");
}

export interface QuoteRequest {
  inputToken: string;
  outputToken: string;
  amountInBase: string;
  /** Percent: 1 = 1%. */
  slippagePct?: number;
  provider?: string;
}

function quoteBody(req: QuoteRequest): Record<string, unknown> {
  return {
    input_token: req.inputToken,
    output_token: req.outputToken,
    amount_in: req.amountInBase,
    ...(req.slippagePct !== undefined ? { slippage_tolerance: req.slippagePct } : {}),
    ...(req.provider ? { provider: req.provider } : {}),
  };
}

export async function getQuote(req: QuoteRequest): Promise<BitflowV2Quote> {
  const quote = await quotesRequest<BitflowV2Quote>("/quote", quoteBody(req));
  requireArray(quote.execution_path, "execution_path");
  return quote;
}

export async function getQuoteRoutes(req: QuoteRequest): Promise<BitflowV2MultiQuote> {
  const data = await quotesRequest<BitflowV2MultiQuote>("/quote/multi", quoteBody(req));
  requireArray(data.routes, "routes");
  return data;
}

export async function getSwapParams(
  route: BitflowV2Route,
  req: QuoteRequest
): Promise<BitflowV2SwapParams> {
  const params = await quotesRequest<BitflowV2SwapParams>("/swap", {
    execution_path: route.execution_path,
    amount_in: req.amountInBase,
    amount_out: route.amount_out,
    input_token: req.inputToken,
    output_token: req.outputToken,
    input_token_decimals: route.input_token_decimals,
    output_token_decimals: route.output_token_decimals,
    slippage_tolerance: req.slippagePct ?? route.slippage_tolerance,
    ...(req.provider ? { provider: req.provider } : {}),
  });
  if (typeof params.swap_contract !== "string" || !params.swap_contract.includes(".")) {
    throw new Error(`Bitflow /swap returned no swap_contract: ${JSON.stringify(params).slice(0, 500)}`);
  }
  if (typeof params.function_name !== "string" || !params.function_name) {
    throw new Error(`Bitflow /swap returned no function_name: ${JSON.stringify(params).slice(0, 500)}`);
  }
  requireArray(params.swap_parameters_typed, "swap_parameters_typed");
  requireArray(params.post_conditions, "post_conditions");
  return params;
}

/** True when `s` is one or more ASCII digits. */
export function isDigits(s: string): boolean {
  if (s.length === 0) return false;
  for (const ch of s) {
    if (ch < "0" || ch > "9") return false;
  }
  return true;
}

/**
 * Convert a decimal amount string to base units without floating point.
 * Rejects more fractional digits than the token has.
 */
export function toBaseUnits(amount: string, decimals: number, symbol: string): string {
  const parts = amount.trim().split(".");
  const whole = parts[0];
  const frac = parts[1] ?? "";
  if (parts.length > 2 || !isDigits(whole) || (parts.length === 2 && !isDigits(frac))) {
    throw new Error(`amountIn '${amount}' is not a positive decimal number`);
  }
  if (frac.length > decimals) {
    throw new Error(`amountIn '${amount}' has ${frac.length} decimal places; ${symbol} has ${decimals}`);
  }
  const base = BigInt(whole + frac.padEnd(decimals, "0"));
  if (base <= 0n) throw new Error(`amountIn '${amount}' must be greater than 0`);
  return base.toString();
}

export function fromBaseUnits(base: string, decimals: number): string {
  const s = BigInt(base).toString().padStart(decimals + 1, "0");
  if (decimals === 0) return s;
  const whole = s.slice(0, s.length - decimals);
  let frac = s.slice(s.length - decimals);
  while (frac.endsWith("0")) frac = frac.slice(0, -1);
  return frac ? `${whole}.${frac}` : whole;
}

function encodeTyped(value: TypedValue, abiType: AbiType, where: string): ClarityValue {
  const mismatch = () =>
    new Error(
      `Bitflow swap parameter ${where} is ${JSON.stringify(value).slice(0, 200)}, which does not fit the router's ABI type ${JSON.stringify(abiType)}`
    );
  if (typeof abiType === "object" && abiType !== null) {
    if ("optional" in abiType) {
      if (value.type === "none") return noneCV();
      const inner = value.type === "some" ? (value.value as TypedValue) : value;
      return someCV(encodeTyped(inner, abiType.optional as AbiType, where));
    }
    if ("tuple" in abiType) {
      if (value.type !== "tuple" || !value.value || typeof value.value !== "object") throw mismatch();
      const fields = abiType.tuple as Array<{ name: string; type: AbiType }>;
      const given = value.value as Record<string, TypedValue>;
      const extra = Object.keys(given).filter((k) => !fields.some((f) => f.name === k));
      if (extra.length) throw new Error(`Bitflow swap parameter ${where} has fields the router does not take: ${extra.join(", ")}`);
      const out: Record<string, ClarityValue> = {};
      for (const f of fields) {
        if (!(f.name in given)) throw new Error(`Bitflow swap parameter ${where} is missing field '${f.name}'`);
        out[f.name] = encodeTyped(given[f.name], f.type, `${where}.${f.name}`);
      }
      return tupleCV(out);
    }
    if ("list" in abiType) {
      if (value.type !== "list" || !Array.isArray(value.value)) throw mismatch();
      const item = (abiType.list as { type: AbiType }).type;
      return listCV((value.value as TypedValue[]).map((v, i) => encodeTyped(v, item, `${where}[${i}]`)));
    }
    throw mismatch();
  }
  switch (abiType) {
    case "uint128":
      if (value.type !== "uint") throw mismatch();
      return uintCV(BigInt(String(value.value)));
    case "int128":
      if (value.type !== "int") throw mismatch();
      return intCV(BigInt(String(value.value)));
    case "bool":
      if (value.type !== "true" && value.type !== "false") throw mismatch();
      return boolCV(value.type === "true");
    case "principal":
    case "trait_reference":
      if (value.type !== "contract" && value.type !== "principal") throw mismatch();
      return principalCV(String(value.value));
    default:
      throw mismatch();
  }
}

/**
 * Build the router call's arguments from `/swap`'s typed parameters, guided by
 * the router function's on-chain ABI. Bitflow returns either the router's
 * `swaps` list (DLMM routers) or one tuple whose keys are the function's
 * argument names (XYK / stableswap helpers).
 */
export function buildSwapArgs(params: BitflowV2SwapParams, fn: AbiFunction): ClarityValue[] {
  const typed = params.swap_parameters_typed;
  const where = `${params.swap_contract}::${fn.name}`;
  const argNames = fn.args.map((a) => a.name);

  if (typed.length === 1 && typed[0].type === "tuple" && typed[0].value && typeof typed[0].value === "object") {
    const keys = Object.keys(typed[0].value as object);
    if (keys.length === argNames.length && keys.every((k) => argNames.includes(k))) {
      const given = typed[0].value as Record<string, TypedValue>;
      return fn.args.map((a) => encodeTyped(given[a.name], a.type, `${where} ${a.name}`));
    }
  }

  const first = fn.args[0];
  if (first && typeof first.type === "object" && first.type !== null && "list" in first.type) {
    const args: ClarityValue[] = [
      encodeTyped({ type: "list", value: typed }, first.type, `${where} ${first.name}`),
    ];
    for (const a of fn.args.slice(1)) {
      if (a.name === "deadline-time" && typeof a.type === "object" && a.type !== null && "optional" in a.type) {
        args.push(noneCV());
        continue;
      }
      throw new Error(`Bitflow /swap returned no value for ${where} argument '${a.name}'`);
    }
    return args;
  }

  throw new Error(
    `Bitflow /swap parameters for ${where} do not match its arguments (${argNames.join(", ")}): ${JSON.stringify(typed).slice(0, 300)}`
  );
}

/**
 * Turn `/swap`'s post conditions into Stacks post conditions.
 *
 * On XYK routes Bitflow returns the output condition with sender `tx-sender`
 * (the wallet "sends >= min-out" of the token it receives), which aborts
 * on-chain. The output is paid by the route's last pool, as Bitflow's DLMM
 * responses and successful mainnet XYK swaps show, so a `>=` condition on
 * `tx-sender` for the output token is attributed to `outputPool`.
 */
/**
 * Check Bitflow's post conditions against the request before they are signed:
 * the wallet's own outflow must be the input token, capped (eq/lte) at the
 * requested amount, and there must be one minimum on the output no lower
 * than the quoted output less the slippage. Bitflow builds both, so without
 * this a wrong /swap answer would be signed as given.
 */
function assertPostConditionType(pc: BitflowV2PostCondition, expectedToken: string, what: string): void {
  const expectStx = expectedToken === BITFLOW_STX_TOKEN;
  if (expectStx && !pc.post_condition_type.endsWith("_stx")) {
    throw new Error(`${what}: expected an STX post condition type, got '${pc.post_condition_type}'.`);
  }
  if (!expectStx && !pc.post_condition_type.endsWith("_fungible")) {
    throw new Error(`${what}: expected a fungible post condition type, got '${pc.post_condition_type}'.`);
  }
}

export function checkSwapPostConditions(
  conditions: BitflowV2PostCondition[],
  request: {
    caller: string;
    inputToken: string;
    outputToken: string;
    amountInBase: string;
    quotedOutBase: string;
    slippagePct: number;
  }
): void {
  const amountIn = BigInt(request.amountInBase);
  const floorOut = (BigInt(request.quotedOutBase) * BigInt(Math.round((100 - request.slippagePct) * 100))) / 10000n;
  let outputMinimums = 0;
  conditions.forEach((pc, i) => {
    const what = `Bitflow post condition ${i} (${pc.condition_code} ${pc.amount} of ${pc.token_contract})`;
    const isCaller = pc.sender_address === "tx-sender" || pc.sender_address === request.caller;
    // The output minimum: on tx-sender (remapped to the pool when signed) or,
    // on DLMM routes, already on the pool. Never on literal caller, because
    // buildSwapPostConditions only remaps "tx-sender".
    if (
      pc.sender_address !== request.caller &&
      pc.token_contract === request.outputToken &&
      pc.condition_code === "greater_than_or_equal_to"
    ) {
      assertPostConditionType(pc, request.outputToken, what);
      outputMinimums += 1;
      if (BigInt(pc.amount) <= 0n || BigInt(pc.amount) < floorOut) {
        throw new Error(`${what}: the output minimum is below the quote less ${request.slippagePct}% (${floorOut}).`);
      }
      return;
    }
    if (!isCaller) return;
    if (pc.token_contract !== request.inputToken) {
      throw new Error(`${what}: the wallet would send a token other than the swap input.`);
    }
    assertPostConditionType(pc, request.inputToken, what);
    if (pc.condition_code !== "equal_to" && pc.condition_code !== "less_than_or_equal_to") {
      throw new Error(`${what}: the wallet's input is not capped.`);
    }
    if (BigInt(pc.amount) > amountIn) {
      throw new Error(`${what}: more than the requested ${request.amountInBase}.`);
    }
  });
  if (outputMinimums !== 1) {
    throw new Error(`Bitflow returned ${outputMinimums} output minimums; expected exactly one.`);
  }
}

export function buildSwapPostConditions(
  conditions: BitflowV2PostCondition[],
  caller: string,
  output: { token: string; pool: string }
): PostCondition[] {
  return conditions.map((pc, i) => {
    const pays =
      pc.sender_address === "tx-sender" &&
      pc.condition_code === "greater_than_or_equal_to" &&
      pc.token_contract === output.token;
    const sender = pays ? output.pool : pc.sender_address === "tx-sender" ? caller : pc.sender_address;
    const amount = BigInt(pc.amount);
    const p = Pc.principal(sender);
    const cmp =
      pc.condition_code === "less_than_or_equal_to"
        ? p.willSendLte(amount)
        : pc.condition_code === "greater_than_or_equal_to"
          ? p.willSendGte(amount)
          : pc.condition_code === "equal_to"
            ? p.willSendEq(amount)
            : null;
    if (!cmp) throw new Error(`Bitflow post condition ${i} has unknown condition_code '${pc.condition_code}'`);
    if (pc.post_condition_type.endsWith("_stx")) return cmp.ustx();
    if (pc.post_condition_type.endsWith("_fungible")) {
      return cmp.ft(pc.token_contract as `${string}.${string}`, pc.token_asset_name);
    }
    throw new Error(`Bitflow post condition ${i} has unknown post_condition_type '${pc.post_condition_type}'`);
  });
}
