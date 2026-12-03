import type { AxiosRequestConfig } from "axios";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createApiClient, API_URL, probeEndpoint, formatPaymentAmount, type ProbeResult, checkSufficientBalance, generateDedupKey, checkDedupCache, recordTransaction, X402_DEDUP_TTL_MS, NETWORK, getPaymentGas, getL402Payment, type X402PaymentGas } from "../services/x402.service.js";
import { getLightningManager } from "../services/lightning-manager.js";
import { STATIC_ENDPOINTS, formatEndpointsTable, type X402Endpoint } from "../endpoints/registry.js";
import {
  discoverOpenApiEndpoints,
  fetchDirectoryEntries,
  type DirectoryEntry,
  type UnavailableSource,
} from "../services/x402-discovery.service.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { X402_HEADERS, decodePaymentResponse } from "../utils/x402-protocol.js";
import type { HttpPaymentStatusResponse } from "@aibtc/tx-schemas/http";
import {
  extractPaymentIdFromPaymentSignature,
  extractTxidFromPaymentSignature,
  pollTransactionConfirmation,
} from "../utils/x402-recovery.js";
import { formatCanonicalPaymentStatus } from "../utils/x402-payment-state.js";
import { emitPaymentLog } from "../utils/x402-payment-logging.js";


interface ParsedEndpointUrl {
  baseUrl: string;
  requestPath: string;
  fullUrl: string;
  params?: Record<string, string>;
}

/**
 * Parse and validate endpoint URL from either a full URL or path+apiUrl combination.
 * Merges any query parameters from the URL into the provided params.
 */
function parseEndpointUrl(options: {
  url?: string;
  path?: string;
  apiUrl?: string;
  params?: Record<string, string>;
}): ParsedEndpointUrl {
  const { url, path, apiUrl } = options;
  let params = options.params;

  if (url) {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") {
      throw new Error("Only HTTPS URLs are allowed for x402 endpoints");
    }
    if (parsed.search) {
      const urlParams = Object.fromEntries(parsed.searchParams);
      params = { ...urlParams, ...params };
    }
    return {
      baseUrl: `${parsed.protocol}//${parsed.host}`,
      requestPath: parsed.pathname,
      fullUrl: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
      params,
    };
  }

  if (path) {
    if (apiUrl && !apiUrl.startsWith("https://")) {
      throw new Error("Only HTTPS URLs are allowed for x402 endpoints");
    }
    const baseUrl = apiUrl || API_URL;
    return {
      baseUrl,
      requestPath: path,
      fullUrl: `${baseUrl}${path}`,
      params,
    };
  }

  throw new Error("Either 'url' or 'path' parameter must be provided");
}

/**
 * Build the callWith object that echoes back original request params,
 * allowing the LLM to copy them into a follow-up execute_x402_endpoint call.
 */
function buildCallWith(options: {
  method: string;
  url?: string;
  path?: string;
  apiUrl?: string;
  params?: Record<string, string>;
  data?: Record<string, unknown>;
  asset?: string;
}): Record<string, unknown> {
  const callWith: Record<string, unknown> = { method: options.method, autoApprove: true };
  if (options.url) callWith.url = options.url;
  if (options.path) callWith.path = options.path;
  if (options.apiUrl) callWith.apiUrl = options.apiUrl;
  if (options.params && Object.keys(options.params).length > 0) callWith.params = options.params;
  if (options.data && Object.keys(options.data).length > 0) callWith.data = options.data;
  // Echo the asset so executing the quote pays in the asset that was quoted.
  if (options.asset) callWith.asset = options.asset;
  return callWith;
}

/**
 * Format an endpoint error into an MCP error response.
 * Provides a helpful hint for 404s and includes HTTP status for other errors.
 */
function formatEndpointError(
  error: unknown,
  endpointLabel: string
): { content: Array<{ type: "text"; text: string }>; isError: true } {
  let message = "Unknown error";
  const axiosError = error as { response?: { status?: number; data?: unknown } };
  if (axiosError.response) {
    if (axiosError.response.status === 404) {
      message = `Endpoint not found: ${endpointLabel}. Use list_x402_endpoints to see available endpoints.`;
    } else {
      message = `HTTP ${axiosError.response.status}: ${JSON.stringify(axiosError.response.data)}`;
    }
  } else if (error instanceof Error) {
    message = error.message;
  }
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  };
}

/**
 * Format a probe result into an MCP JSON response.
 * Shared by execute_x402_endpoint (safe mode) and probe_x402_endpoint.
 */
function formatProbeResponse(
  result: ProbeResult,
  method: string,
  fullUrl: string,
  callWithOptions: Parameters<typeof buildCallWith>[0],
  messagePrefix?: string
): ReturnType<typeof createJsonResponse> {
  if (result.type === 'free') {
    return createJsonResponse({
      type: 'free',
      endpoint: `${method} ${fullUrl}`,
      message: 'This endpoint is free (no payment required)',
      response: result.data,
    });
  }

  const prefix = messagePrefix ?? 'No payment made. ';

  if (result.type === 'l402_required') {
    const lightningReady = getLightningManager().isUnlocked();
    const overCap = result.amountSats > result.maxSatsPerInvoice;
    if (result.amountSats === 0) {
      return createJsonResponse({
        type: 'l402_required',
        endpoint: `${method} ${fullUrl}`,
        message: `${prefix}This endpoint asks for an L402 (Lightning) payment, but its invoice has no amount. Amountless invoices are never paid automatically.`,
        payment: { rail: 'L402', amountSats: 0, ...(result.description && { description: result.description }) },
      });
    }
    const nextStep = NETWORK !== 'mainnet'
      ? 'Lightning (L402) is mainnet-only, so this endpoint cannot be paid on this network.'
      : overCap
      ? `It is above the ${result.maxSatsPerInvoice}-sat per-invoice cap (L402_MAX_SATS_PER_INVOICE), so it will not be paid automatically.`
      : lightningReady
        ? 'To execute and pay over Lightning, call execute_x402_endpoint with autoApprove: true and the parameters shown in callWith below.'
        : result.stacksUnlockSwitchesRail
          ? 'The Lightning wallet is locked: run lightning_unlock, then call execute_x402_endpoint with autoApprove: true and the parameters in callWith. Check lightning_status for the balance.'
          : 'The Lightning wallet is locked: run wallet_unlock (it unlocks a Lightning wallet derived from it with the same password) or lightning_unlock, then call execute_x402_endpoint with autoApprove: true and the parameters in callWith. Check lightning_status for the balance.';
    // Unlocking the Stacks wallet changes which rail is paid: say so up front.
    const railNote = result.stacksUnlockSwitchesRail
      ? result.x402Alternative
        ? ` Note: the Stacks wallet is locked. Running wallet_unlock switches this payment to x402 at ${result.x402Alternative.formatted} instead.`
        : ` Note: the Stacks wallet is locked. Running wallet_unlock sends this payment to x402, which would fail: ${result.x402Unavailable ?? 'no payable option'}.`
      : '';
    return createJsonResponse({
      type: 'l402_required',
      endpoint: `${method} ${fullUrl}`,
      message: `${prefix}This endpoint costs ${result.amountSats} sats, paid over Lightning (L402). ${nextStep}${railNote}`,
      payment: {
        rail: 'L402',
        amountSats: result.amountSats,
        ...(result.description && { description: result.description }),
        maxSatsPerInvoice: result.maxSatsPerInvoice,
      },
      lightningUnlocked: lightningReady,
      ...(result.x402Alternative && { x402Alternative: { rail: 'x402', ...result.x402Alternative } }),
      callWith: buildCallWith(callWithOptions),
    });
  }

  // Derive the message from the same asset the machine-readable block reports.
  // These used to disagree — the text said "29 STX" while payment.asset was
  // USDCx — because the formatter treated every unknown token as STX (#613).
  const formattedCost = formatPaymentAmount(result.amount, result.asset);
  // Mirrors the interceptor: x402 wins only when the payment-required header
  // offers a Stacks option and the Stacks wallet is unlocked; otherwise the
  // L402 challenge is paid. (v1 + L402 is quoted as l402_required upstream.)
  const l402Note = (() => {
    if (result.l402Unavailable) return ` It also sent an L402 (Lightning) challenge that could not be read (${result.l402Unavailable}).`;
    if (!result.l402) return '';
    const { amountSats, maxSatsPerInvoice } = result.l402;
    if (amountSats === 0) return ' It also sends an L402 (Lightning) challenge whose invoice has no amount; that is never paid.';
    const capNote = amountSats > maxSatsPerInvoice
      ? ` (above the ${maxSatsPerInvoice}-sat per-invoice cap, so it is refused)`
      : '';
    const hasStacksOption = (result.accepts ?? []).some((o) => o.network?.startsWith('stacks:'));
    return hasStacksOption
      ? ` It also accepts ${amountSats} sats over Lightning (L402)${capNote}, used only when the Stacks wallet is locked and the Lightning wallet is unlocked.`
      : ` It also accepts ${amountSats} sats over Lightning (L402)${capNote}; none of the x402 options above is on Stacks, so this client pays over Lightning.`;
  })();
  const alternatives = (result.accepts ?? []).filter((o) => o.asset !== result.asset);
  const altNote =
    alternatives.length > 0
      ? ` This endpoint also accepts ${alternatives
          .map((o) => `${o.formatted}${o.payable ? '' : ' [not payable by this client]'}`)
          .join(', ')} — pass the \`asset\` parameter to pay with one of those instead.`
      : '';
  return createJsonResponse({
    type: 'payment_required',
    endpoint: `${method} ${fullUrl}`,
    message: `${prefix}This endpoint costs ${formattedCost}. To execute and pay, call execute_x402_endpoint with autoApprove: true and the parameters shown in callWith below.${altNote}${l402Note}`,
    payment: {
      amount: result.amount,
      asset: result.asset,
      ...(result.symbol && { symbol: result.symbol }),
      recipient: result.recipient,
      network: result.network,
    },
    ...(result.accepts && result.accepts.length > 0 && { accepts: result.accepts }),
    ...(result.l402 && {
      l402: {
        rail: 'L402',
        amountSats: result.l402.amountSats,
        maxSatsPerInvoice: result.l402.maxSatsPerInvoice,
        ...(result.l402.description && { description: result.l402.description }),
      },
    }),
    callWith: buildCallWith(callWithOptions),
  });
}

/**
 * One line saying who pays STX gas for a payment that was signed but whose
 * call failed, or "" when none was signed. The fee is only charged if the
 * payment settles on chain, which a failed call does not tell us.
 */
function formatGasLine(gas: X402PaymentGas | undefined): string {
  if (!gas) return "";
  return gas.sponsored
    ? "\n\nGas: sponsored (the endpoint's relay pays the STX fee if the payment settles)."
    : `\n\nGas: self-paid; the payment was signed with a ${gas.feeUstx} uSTX fee, charged only if it settles on chain.`;
}

export function registerEndpointTools(server: McpServer): void {
  // List x402 endpoints
  server.registerTool(
    "list_x402_endpoints",
    {
      description: `List x402 API endpoints. x402.aibtc.com and stx402.com are read live from their OpenAPI specs; the stx402.com directory lists x402 endpoints registered by third parties.

Sources:
- x402.biwas.xyz: DeFi analytics, market data, wallet analysis, Zest/ALEX protocols
- x402.aibtc.com: AI inference, Stacks utilities, hashing, storage (live)
- stx402.com: x402 endpoint registry, agent registry (ERC-8004), links (live)
- aibtc.com: Inbox messaging
- directory: third-party endpoints registered at stx402.com (live, mainnet). Unverified entries are hidden unless includeUnverified is true — probe before paying.

Costs from live specs are tiers ("paid (standard)", "paid (dynamic)"); use probe_x402_endpoint for the exact price.`,
      inputSchema: z.object({
        source: z
          .enum(["x402.biwas.xyz", "x402.aibtc.com", "stx402.com", "aibtc.com", "directory", "all"])
          .optional()
          .default("all")
          .describe("Filter by API source"),
        category: z
          .string()
          .optional()
          .describe("Filter by category (case-insensitive)"),
        search: z
          .string()
          .optional()
          .describe("Search endpoints by keyword (searches path, description, category)"),
        showFreeOnly: z
          .boolean()
          .optional()
          .describe("Only show free endpoints (no payment required)"),
        showPaidOnly: z
          .boolean()
          .optional()
          .describe("Only show paid endpoints (require x402 payment)"),
        includeUnverified: z
          .boolean()
          .optional()
          .default(false)
          .describe("Include unverified third-party entries from the stx402.com directory"),
      }),
    },
    async ({ source, category, search, showFreeOnly, showPaidOnly, includeUnverified }) => {
      try {
        const wanted = source ?? "all";
        const unavailable: UnavailableSource[] = [];

        let endpoints: X402Endpoint[] = STATIC_ENDPOINTS.filter(
          (ep) => wanted === "all" || ep.source === wanted
        );

        if (wanted === "all" || wanted === "x402.aibtc.com" || wanted === "stx402.com") {
          const live = await discoverOpenApiEndpoints();
          endpoints.push(...live.endpoints.filter((ep) => wanted === "all" || ep.source === wanted));
          unavailable.push(
            ...live.unavailable.filter((u) => wanted === "all" || u.source === wanted)
          );
        }

        let directory: DirectoryEntry[] = [];
        // Directory entries carry no method or price, so they only answer
        // unfiltered or keyword/category browsing, not free/paid filters.
        if ((wanted === "all" || wanted === "directory") && !showFreeOnly && !showPaidOnly) {
          if (NETWORK !== "mainnet") {
            if (wanted === "directory") {
              unavailable.push({ source: "directory", error: "the stx402.com directory lists mainnet endpoints only" });
            }
          } else {
            try {
              directory = (await fetchDirectoryEntries()).filter(
                (e) => includeUnverified || e.status === "verified"
              );
            } catch (error) {
              unavailable.push({
                source: "directory",
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }

        if (showFreeOnly) {
          endpoints = endpoints.filter((ep) => ep.cost === "FREE");
        } else if (showPaidOnly) {
          endpoints = endpoints.filter((ep) => ep.cost !== "FREE");
        }

        if (category) {
          const c = category.toLowerCase();
          endpoints = endpoints.filter((ep) => ep.category.toLowerCase() === c);
          directory = directory.filter((e) => e.category.toLowerCase() === c);
        }

        if (search) {
          const q = search.toLowerCase();
          endpoints = endpoints.filter(
            (ep) =>
              ep.path.toLowerCase().includes(q) ||
              ep.description.toLowerCase().includes(q) ||
              ep.category.toLowerCase().includes(q)
          );
          directory = directory.filter(
            (e) =>
              e.name.toLowerCase().includes(q) ||
              e.url.toLowerCase().includes(q) ||
              e.category.toLowerCase().includes(q)
          );
        }

        const unavailableText =
          unavailable.length > 0
            ? `\n\n## Unavailable sources\n${unavailable.map((u) => `- ${u.source}: ${u.error}`).join("\n")}`
            : "";

        if (endpoints.length === 0 && directory.length === 0) {
          return {
            content: [
              {
                type: "text" as const,
                text:
                  `No endpoints found matching your criteria (source: ${wanted}).` +
                  unavailableText +
                  `\n\nIf you're looking to perform a direct blockchain action (transfer STX, call a contract), those are available via separate tools.`,
              },
            ],
          };
        }

        const directoryText =
          directory.length > 0
            ? `\n\n## Directory (stx402.com, third-party)\n` +
              directory
                .map((e) => `- ${e.name} [${e.category}, ${e.status}]\n  ${e.url}`)
                .join("\n")
            : "";

        return {
          content: [
            {
              type: "text" as const,
              text:
                `# Available x402 Endpoints (${endpoints.length + directory.length} total)\n\n` +
                `Source: ${wanted}\nDefault API: ${API_URL}\n` +
                (endpoints.length > 0 ? `\n${formatEndpointsTable(endpoints)}` : "") +
                directoryText +
                unavailableText +
                `\n\n---\nUse execute_x402_endpoint to call an endpoint: pass apiUrl="https://<source>" with the path ` +
                `(the source is in each heading; a bare path goes to ${API_URL}), or the full url for directory entries. ` +
                `Use probe_x402_endpoint first to see the exact price.`,
            },
          ],
        };
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Execute x402 endpoint
  server.registerTool(
    "execute_x402_endpoint",
    {
      description: `Execute an x402 or L402 API endpoint. Payment is handled automatically.

Rails: x402 pays in STX/sBTC from the Stacks wallet; L402 pays a Lightning invoice in sats from the Lightning wallet (mainnet only: on testnet L402 endpoints cannot be paid). wallet_unlock also unlocks a Lightning wallet derived from it (same password); otherwise use lightning_unlock. When an endpoint offers both, x402 is used while the Stacks wallet is unlocked.

Supported sources:
- x402.aibtc.com (mainnet) / x402.aibtc.dev (testnet), the default: Use path like "/inference/openrouter/chat"
- x402.biwas.xyz: Use apiUrl="https://x402.biwas.xyz" with path like "/api/pools/trending"
- stx402.com: Use apiUrl="https://stx402.com" with path like "/registry/list"
- aibtc.com (mainnet) / aibtc.dev (testnet): Use apiUrl="https://aibtc.com" with path like "/api/inbox/{address}"
- Any x402- or L402-compatible URL: Use url parameter with full endpoint URL

Use list_x402_endpoints to discover available endpoints.

A paid x402 result includes txid and gas: {sponsored, feeUstx}. Sponsored means the endpoint's relay pays the STX fee (feeUstx "0"); otherwise this wallet paid feeUstx on top of the price.
A paid L402 result includes lightning: {amountSats, feesPaidSats, reusedCachedCredential}. Fund the Lightning wallet with lightning_fund_from_btc, then lightning_claim_deposit.

For aibtc.com inbox messages, use send_inbox_message_direct instead — it signs a standard sBTC transfer and settles directly through the x402 facilitator.`,
      inputSchema: z.object({
        method: z
          .enum(["GET", "POST", "PUT", "DELETE"])
          .default("GET")
          .describe("HTTP method"),
        url: z
          .string()
          .url()
          .optional()
          .describe("Full endpoint URL (e.g., 'https://x402.aibtc.com/hashing/sha256'). Takes precedence over path+apiUrl."),
        path: z
          .string()
          .optional()
          .describe("API endpoint path (e.g., '/api/pools/trending'). Required if url is not provided."),
        apiUrl: z
          .string()
          .url()
          .optional()
          .describe("API base URL: https:// plus the source host from list_x402_endpoints (x402.aibtc.com, x402.biwas.xyz, stx402.com, aibtc.com). Defaults to x402.aibtc.com (testnet x402.aibtc.dev)."),
        params: z
          .record(z.string(), z.string())
          .optional()
          .describe("Query parameters for GET requests"),
        data: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Request body for POST/PUT requests"),
        autoApprove: z
          .boolean()
          .optional()
          .default(false)
          .describe("Skip cost probe and execute immediately. When false (default), probes first and returns cost info for paid endpoints. When true, executes atomically like before. Free endpoints always execute transparently."),
        asset: z
          .string()
          .optional()
          .describe(
            "Which asset to pay with when the endpoint accepts several. Accepts a symbol (\"sBTC\", \"STX\") or a full contract identifier. Defaults to the first asset this client can pay. Only STX and sBTC can be signed; requesting any other asset returns an error listing what is accepted."
          ),
      }),
    },
    async ({ method, url, path, apiUrl, params, data, autoApprove, asset }) => {
      let fullUrl = "";
      // Hoisted so the catch can record a broadcast payment for dedup — a
      // failed settlement still spends real funds (#630).
      let dedupKey: string | null = null;

      try {
        const parsed = parseEndpointUrl({ url, path, apiUrl, params });
        fullUrl = parsed.fullUrl;
        params = parsed.params;

        if (!autoApprove) {
          const probeResult = await probeEndpoint({ method, url: fullUrl, params, data, asset });
          return formatProbeResponse(probeResult, method, fullUrl, { method, url, path, apiUrl, params, data, asset });
        }

        // autoApprove=true: check dedup cache before any network request, then execute
        // with a single request. Balance validation happens inside the onBeforePayment
        // callback when the interceptor receives the 402, eliminating the separate probe.
        dedupKey = generateDedupKey(method, fullUrl, params, data);
        const existingTxid = await checkDedupCache(dedupKey);
        if (existingTxid?.startsWith("l402:")) {
          const windowSeconds = Math.round(X402_DEDUP_TTL_MS / 1000);
          return createJsonResponse({
            endpoint: `${method} ${fullUrl}`,
            message: `An identical request paid (or may have paid) a Lightning invoice within the last ${windowSeconds} seconds, and a retry would pay again. This prevents accidental duplicate payments.`,
            txid: null,
            note: `Lightning payments have no Stacks txid: check lightning_status for the balance before retrying. Wait ${windowSeconds}s or vary the endpoint/params to force a new payment.`,
          });
        }
        if (existingTxid) {
          const windowSeconds = Math.round(X402_DEDUP_TTL_MS / 1000);
          const pending = existingTxid.startsWith("pending:");
          return createJsonResponse({
            endpoint: `${method} ${fullUrl}`,
            // Deliberately says "broadcast", not "paid": the entry is written
            // whenever a payment was signed and broadcast, including when
            // settlement then reported an error. Claiming it succeeded would
            // be wrong in exactly the cases the caller most needs to check.
            message: `An identical request already broadcast a payment within the last ${windowSeconds} seconds. This prevents accidental duplicate payments.`,
            // A prior attempt whose txid was never observable is recorded with a
            // synthetic marker. Report it as null rather than leaking the marker,
            // which is not a chain txid and must not be treated as one.
            txid: pending ? null : existingTxid,
            ...(pending && {
              txidNote:
                "The earlier payment was broadcast but its txid was not observable in the response. " +
                "Query get_account_transactions to find the settled txid before paying again.",
            }),
            note: `The earlier payment may have settled even if it reported an error — verify it before retrying. Wait ${windowSeconds}s or vary the endpoint/params to force a new transaction.`,
          });
        }

        const api = await createApiClient(parsed.baseUrl, {
          toolName: "execute_x402_endpoint",
          asset,
          onBeforePayment: async (requirements) => {
            // Self-paid payments also need STX for the fee; sponsored ones don't.
            await checkSufficientBalance(requirements.account, requirements.amount, requirements.asset, requirements.sponsored);
          },
        });
        const response = await api.request({ method, url: parsed.requestPath, params, data });

        const paymentResponseTxid =
          decodePaymentResponse(response.headers?.[X402_HEADERS.PAYMENT_RESPONSE])?.transaction ||
          undefined;
        const paymentBodyTxid = (response.data as { payment?: { txid?: unknown } })?.payment?.txid;
        const rawTxid = (response.data as { txid?: string; payment_txid?: string })?.txid ||
                     (response.data as { payment_txid?: string })?.payment_txid ||
                     paymentResponseTxid ||
                     (typeof paymentBodyTxid === "string" ? paymentBodyTxid : undefined) ||
                     response.headers?.['x-transaction-id'] ||
                     undefined;

        // Detect whether a payment was made by checking for the payment-signature
        // header added by the x402 interceptor. This is more reliable than checking
        // for a txid, which some endpoints may not return.
        const paymentSigHeader = (response as { config?: { headers?: Record<string, string> } })
          .config?.headers?.[X402_HEADERS.PAYMENT_SIGNATURE];
        const paymentAttempted = Boolean(paymentSigHeader);

        // Never invent a placeholder txid when payment was attempted but the
        // response doesn't expose one — a fake string actively misleads
        // downstream tooling and operators (see #487). Surface txid: null
        // with an explicit recovery hint so the caller can discover the
        // real txid via get_account_transactions.
        const txid: string | null = rawTxid ?? null;

        // Keep dedup tracking active even when the txid is not yet
        // observable, using a synthetic pending marker that cannot be
        // confused for a real chain txid.
        if (paymentAttempted) {
          await recordTransaction(dedupKey, txid ?? `pending:${dedupKey}`);
        }
        // A successful L402 call is not recorded for dedup: its credential is
        // cached, so an identical call reuses it without paying.
        const l402Paid = getL402Payment(response.config);

        // Build the txid response fields per the behavior matrix:
        //   payment attempted + observable txid → { txid: "0x..." }
        //   payment attempted + unobservable     → { txid: null, txidNote: "..." }
        //   no payment + observable txid         → { txid: "0x..." }
        //   no payment + no txid                 → {}
        const txidFields = paymentAttempted
          ? {
              txid,
              ...(txid === null && {
                txidNote:
                  "Payment broadcast; real txid not yet observable in response. " +
                  "Query get_account_transactions to discover the settled txid for verification or recovery.",
              }),
            }
          : txid !== null
            ? { txid }
            : {};

        // Who paid STX gas for the payment, as decided when it was signed.
        const gas = getPaymentGas(response.config);
        return createJsonResponse({
          endpoint: `${method} ${fullUrl}`,
          response: response.data,
          ...txidFields,
          ...(gas && { gas }),
          ...(l402Paid && { lightning: { rail: 'L402', ...l402Paid } }),
        });
      } catch (error) {
        const label = fullUrl || url || path || "unknown";

        // Txid recovery: when payment was attempted but settlement failed,
        // extract the txid from the payment-signature header (set by the axios
        // interceptor in x402.service.ts) and return it so the agent can verify.
        const axiosError = error as {
          config?: { headers?: Record<string, string> };
          response?: { status?: number; data?: unknown };
          x402PaymentStatus?: unknown;
          x402PaymentDecision?: { summary?: string };
        } & { config?: AxiosRequestConfig };
        const canonicalStatus = axiosError.x402PaymentStatus as
          | HttpPaymentStatusResponse
          | undefined;

        // The presence of this header means the interceptor signed and
        // broadcast a payment. That spends real funds whether or not
        // settlement succeeded, so record it for dedup before returning any
        // error — otherwise an identical retry passes the dedup guard and pays
        // a second time for an invoice already settled on chain (#630).
        // Mirrors the success path, including the synthetic pending marker
        // used when the txid is not yet observable.
        const paymentSigHeader = axiosError.config?.headers?.[X402_HEADERS.PAYMENT_SIGNATURE];
        // A signed payment may still settle after the call failed, so say who
        // pays gas on every error path too.
        const gasLine = formatGasLine(getPaymentGas(axiosError.config));
        if (paymentSigHeader && dedupKey) {
          const broadcastTxid = extractTxidFromPaymentSignature(paymentSigHeader);
          await recordTransaction(dedupKey, broadcastTxid ?? `pending:${dedupKey}`);
        }

        if (canonicalStatus) {
          const baseError = formatEndpointError(error, label);
          const fallbackTxid = paymentSigHeader
            ? extractTxidFromPaymentSignature(paymentSigHeader)
            : null;
          const fallbackPaymentId = paymentSigHeader
            ? extractPaymentIdFromPaymentSignature(paymentSigHeader)
            : null;

          let text =
            baseError.content[0].text +
            `\n\nCanonical payment status:\n${formatCanonicalPaymentStatus(canonicalStatus)}`;

          if (axiosError.x402PaymentDecision?.summary) {
            text += `\n\nGuidance: ${axiosError.x402PaymentDecision.summary}`;
          }

          if (fallbackPaymentId && fallbackPaymentId !== canonicalStatus.paymentId) {
            text += `\n\nRequest paymentId: ${fallbackPaymentId}`;
          }

          if (fallbackTxid && fallbackTxid !== canonicalStatus.txid) {
            const confirmation = await pollTransactionConfirmation(fallbackTxid, NETWORK);
            text +=
              `\n\nOperational fallback only:\n` +
              `  txid: ${confirmation.txid}\n` +
              `  status: ${confirmation.status}\n` +
              `  explorer: ${confirmation.explorer}`;
          }

          return {
            ...baseError,
            content: [{ type: "text" as const, text: text + gasLine }],
          };
        }

        if (paymentSigHeader) {
          const txid = extractTxidFromPaymentSignature(paymentSigHeader);
          const fallbackPaymentId = extractPaymentIdFromPaymentSignature(paymentSigHeader);
          if (txid) {
            // Poll briefly to get current status
            const confirmation = await pollTransactionConfirmation(txid, NETWORK);
            emitPaymentLog("payment.fallback_used", {
              tool: "execute_x402_endpoint",
              paymentId: fallbackPaymentId,
              status: confirmation.status,
              action: "txid_recovery",
              compatShimUsed: false,
            });
            const baseError = formatEndpointError(error, label);
            return {
              ...baseError,
              content: [
                {
                  type: "text" as const,
                  text: baseError.content[0].text +
                    `\n\nCanonical payment status was unavailable, so only txid recovery fallback is available.\n` +
                    `Transaction recovery info:\n` +
                    `  txid: ${confirmation.txid}\n` +
                    `  status: ${confirmation.status}\n` +
                    `  explorer: ${confirmation.explorer}` +
                    gasLine,
                },
              ],
            };
          }

          // No txid from the header: a sponsored payment (the relay assigns its
          // txid when it sponsors) or one that didn't decode. It may still have
          // settled, so point at where the real txid can be found.
          const baseError = formatEndpointError(error, label);
          return {
            ...baseError,
            content: [
              {
                type: "text" as const,
                text: baseError.content[0].text +
                  `\n\nA payment was signed, but its txid is not known here` +
                  (fallbackPaymentId ? ` (paymentId: ${fallbackPaymentId})` : "") +
                  `. It may have settled: query get_account_transactions for this wallet before paying again.` +
                  gasLine,
              },
            ],
          };
        }

        // A Lightning payment made (or maybe made) before this error is real
        // spend: say so, and block an identical retry only when it would pay
        // again (credential dropped, or the payment's outcome is unknown).
        const l402Paid = getL402Payment(axiosError.config);
        if (l402Paid && !l402Paid.reusedCachedCredential) {
          const paysAgain = l402Paid.credentialDropped || l402Paid.outcomeUnknown;
          if (paysAgain && dedupKey) await recordTransaction(dedupKey, `l402:${dedupKey}`);
          const note = l402Paid.outcomeUnknown
            ? `Lightning (L402): the ${l402Paid.amountSats}-sat invoice may have been paid before this error (check lightning_status). An identical call is blocked for the dedup window.`
            : l402Paid.credentialDropped
              ? `Lightning (L402): ${l402Paid.amountSats} sats (+${l402Paid.feesPaidSats} sats routing fees) were paid, but the server rejected the credential. Retrying pays again; an identical call is blocked for the dedup window.`
              : `Lightning (L402): ${l402Paid.amountSats} sats (+${l402Paid.feesPaidSats} sats routing fees) were paid; the credential is cached, so retrying does not pay again.`;
          const baseError = formatEndpointError(error, label);
          return {
            ...baseError,
            content: [{ type: "text" as const, text: `${baseError.content[0].text}\n\n${note}` }],
          };
        }

        return formatEndpointError(error, label);
      }
    }
  );

  // Probe x402 endpoint (discover cost without paying)
  server.registerTool(
    "probe_x402_endpoint",
    {
      description: `Probe an x402 or L402 API endpoint to discover its cost WITHOUT making payment.
x402 prices are in STX/sBTC; L402 (Lightning) prices are in sats, decoded from the challenge's invoice.

This tool is useful for:
- Discovering the cost of a paid endpoint before executing
- Checking if an endpoint is free or requires payment
- Presenting costs to users for approval before paying

For free endpoints, returns the response data directly.
For paid endpoints, returns payment details (amount, asset, recipient) without executing payment.

After probing a paid endpoint, use execute_x402_endpoint to actually execute and pay.

Supported sources:
- x402.aibtc.com (mainnet) / x402.aibtc.dev (testnet), the default: Use path like "/inference/openrouter/chat"
- x402.biwas.xyz: Use apiUrl="https://x402.biwas.xyz" with path like "/api/pools/trending"
- stx402.com: Use apiUrl="https://stx402.com" with path like "/registry/list"
- aibtc.com (mainnet) / aibtc.dev (testnet): Use apiUrl="https://aibtc.com" with path like "/api/inbox/{address}"
- Any x402- or L402-compatible URL: Use url parameter with full endpoint URL`,
      inputSchema: z.object({
        method: z
          .enum(["GET", "POST", "PUT", "DELETE"])
          .default("GET")
          .describe("HTTP method"),
        url: z
          .string()
          .url()
          .optional()
          .describe("Full endpoint URL (e.g., 'https://x402.aibtc.com/hashing/sha256'). Takes precedence over path+apiUrl."),
        path: z
          .string()
          .optional()
          .describe("API endpoint path (e.g., '/api/pools/trending'). Required if url is not provided."),
        apiUrl: z
          .string()
          .url()
          .optional()
          .describe("API base URL: https:// plus the source host from list_x402_endpoints (x402.aibtc.com, x402.biwas.xyz, stx402.com, aibtc.com). Defaults to x402.aibtc.com (testnet x402.aibtc.dev)."),
        params: z
          .record(z.string(), z.string())
          .optional()
          .describe("Query parameters for GET requests"),
        data: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Request body for POST/PUT requests"),
        asset: z
          .string()
          .optional()
          .describe(
            "Quote the cost in this asset when the endpoint accepts several. Accepts a symbol (\"sBTC\", \"STX\") or a full contract identifier. Defaults to the first asset this client can pay; the full accepts[] list is always returned."
          ),
      }),
    },
    async ({ method, url, path, apiUrl, params, data, asset }) => {
      let fullUrl = "";

      try {
        const parsed = parseEndpointUrl({ url, path, apiUrl, params });
        fullUrl = parsed.fullUrl;
        params = parsed.params;

        const result = await probeEndpoint({ method, url: fullUrl, params, data, asset });
        return formatProbeResponse(result, method, fullUrl, { method, url, path, apiUrl, params, data, asset });
      } catch (error) {
        return formatEndpointError(error, fullUrl || "unknown");
      }
    }
  );
}
