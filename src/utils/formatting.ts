/**
 * Format STX amount from micro-STX to STX
 */
export function formatStx(microStx: string | bigint): string {
  const value = BigInt(microStx);
  const stx = value / BigInt(1_000_000);
  const remainder = value % BigInt(1_000_000);

  if (remainder === BigInt(0)) {
    return `${stx} STX`;
  }

  const decimal = remainder.toString().padStart(6, "0").replace(/0+$/, "");
  return `${stx}.${decimal} STX`;
}

/**
 * Convert satoshis to an exact sBTC decimal string, without a unit suffix.
 *
 * Integer division truncates: 50_000_000n / 100_000_000n is 0n, so a half-sBTC
 * balance renders as "0". This keeps every sat by splitting the value into a
 * whole part and an 8-digit remainder, then trimming trailing zeros.
 */
export function satsToSbtcString(sats: string | bigint): string {
  const value = BigInt(sats);
  const negative = value < BigInt(0);
  const absolute = negative ? -value : value;
  const btc = absolute / BigInt(100_000_000);
  const remainder = absolute % BigInt(100_000_000);
  const sign = negative ? "-" : "";

  if (remainder === BigInt(0)) {
    return `${sign}${btc}`;
  }

  const decimal = remainder.toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${btc}.${decimal}`;
}

/**
 * Format sBTC amount from sats to BTC
 */
export function formatSbtc(sats: string | bigint): string {
  return `${satsToSbtcString(sats)} sBTC`;
}

/**
 * Format satoshis as a trimmed BTC string (e.g. "0.001 BTC")
 */
export function formatBtc(satoshis: number): string {
  const btc = satoshis / 100_000_000;
  return btc.toFixed(8).replace(/\.?0+$/, "") + " BTC";
}

/**
 * Format token amount with decimals
 */
export function formatTokenAmount(
  amount: string | bigint,
  decimals: number,
  symbol?: string
): string {
  const value = BigInt(amount);
  const divisor = BigInt(10 ** decimals);
  const whole = value / divisor;
  const remainder = value % divisor;

  let result: string;
  if (remainder === BigInt(0)) {
    result = whole.toString();
  } else {
    const decimal = remainder.toString().padStart(decimals, "0").replace(/0+$/, "");
    result = `${whole}.${decimal}`;
  }

  return symbol ? `${result} ${symbol}` : result;
}

/**
 * Parse STX amount string to micro-STX
 */
export function parseStxAmount(amount: string): bigint {
  // Remove STX suffix if present
  const cleaned = amount.replace(/\s*STX$/i, "").trim();

  if (cleaned.includes(".")) {
    const [whole, decimal] = cleaned.split(".");
    const paddedDecimal = (decimal || "").padEnd(6, "0").slice(0, 6);
    return BigInt(whole || "0") * BigInt(1_000_000) + BigInt(paddedDecimal);
  }

  return BigInt(cleaned) * BigInt(1_000_000);
}

/**
 * Format address for display (truncated)
 */
export function formatAddress(address: string, chars: number = 8): string {
  if (address.length <= chars * 2 + 3) {
    return address;
  }
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * Format transaction ID for display
 */
export function formatTxId(txid: string, chars: number = 8): string {
  return formatAddress(txid, chars);
}

/**
 * Format date from timestamp
 */
export function formatDate(timestamp: number): string {
  return new Date(timestamp * 1000).toISOString();
}

/**
 * Format block height
 */
export function formatBlockHeight(height: number): string {
  return height.toLocaleString();
}

/**
 * Create JSON response for MCP tools
 */
export function createJsonResponse(data: unknown): {
  content: Array<{ type: "text"; text: string }>;
} {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

/**
 * A failed tool call that still returns structured JSON (an `error` or
 * `success: false` payload with hints the agent can act on). `isError` tells
 * the MCP client the call failed; without it a refused swap or a cancelled
 * transaction is reported as a successful call.
 */
export function createJsonErrorResponse(data: unknown): {
  content: Array<{ type: "text"; text: string }>;
  isError: true;
} {
  return { ...createJsonResponse(data), isError: true };
}

/**
 * Create success response for MCP tools
 */
export function createSuccessResponse(
  message: string,
  data?: unknown
): {
  content: Array<{ type: "text"; text: string }>;
} {
  const response = data
    ? { success: true, message, ...data }
    : { success: true, message };

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(response, null, 2),
      },
    ],
  };
}
