/**
 * Static x402 endpoint entries for hosts that do not publish an OpenAPI spec.
 *
 * x402.aibtc.com and stx402.com publish `openapi.json`, so their endpoints are
 * discovered live (see services/x402-discovery.service.ts) instead of listed here.
 */

export type StaticX402Source = "aibtc.com";

export interface X402Endpoint {
  path: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  description: string;
  cost: string;
  category: string;
  source: string;
  params?: Record<string, string>;
  body?: Record<string, string>;
}

// =============================================================================
// aibtc.com ENDPOINTS (Inbox Messaging)
// =============================================================================

const AIBTC_INBOX_FREE_ENDPOINTS: X402Endpoint[] = [
  {
    path: "/api/inbox/{address}",
    method: "GET",
    description: "Retrieve messages for an address",
    cost: "FREE",
    category: "Inbox",
    source: "aibtc.com",
    params: { address: "Stacks address" },
  },
  {
    path: "/api/inbox/{address}/{messageId}",
    method: "DELETE",
    description: "Delete a message by ID",
    cost: "FREE",
    category: "Inbox",
    source: "aibtc.com",
    params: { address: "Stacks address", messageId: "Message ID" },
  },
];

const AIBTC_INBOX_PAID_ENDPOINTS: X402Endpoint[] = [
  {
    path: "/api/inbox/{address}",
    method: "POST",
    description:
      "Send a paid x402 message to an agent's inbox. Use the send_inbox_message_direct tool: " +
      "it builds this request, checks the balance and meters the payment",
    cost: "100 sats sBTC (set by the inbox 402)",
    category: "Inbox",
    source: "aibtc.com",
    params: { address: "Recipient Bitcoin address (bc1...)" },
    body: {
      toBtcAddress: "Recipient Bitcoin address (bc1...)",
      toStxAddress: "Recipient Stacks address (SP...)",
      content: "Message content (max 500 characters)",
    },
  },
];

export const STATIC_ENDPOINTS: X402Endpoint[] = [
  ...AIBTC_INBOX_PAID_ENDPOINTS,
  ...AIBTC_INBOX_FREE_ENDPOINTS,
];

/**
 * Format endpoints for display, grouped by category and source.
 */
export function formatEndpointsTable(endpoints: X402Endpoint[]): string {
  const grouped = endpoints.reduce(
    (acc, endpoint) => {
      const key = `${endpoint.category} (${endpoint.source})`;
      if (!acc[key]) {
        acc[key] = [];
      }
      acc[key].push(endpoint);
      return acc;
    },
    {} as Record<string, X402Endpoint[]>
  );

  let output = "";
  for (const [category, eps] of Object.entries(grouped)) {
    output += `\n## ${category}\n`;
    for (const ep of eps) {
      output += `- ${ep.method} ${ep.path} (${ep.cost})\n  ${ep.description}\n`;
      if (ep.params) {
        output += `  Params: ${JSON.stringify(ep.params)}\n`;
      }
      if (ep.body) {
        output += `  Body: ${JSON.stringify(ep.body)}\n`;
      }
    }
  }
  return output.trim();
}
