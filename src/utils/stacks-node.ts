import { getApiBaseUrl, type Network } from "../config/networks.js";
import { getStacksApiUrl } from "./storage.js";
import { timedFetch } from "./http.js";

/**
 * Fetch for stacks.js `broadcastTransaction`. stacks.js parses a rejected
 * broadcast's body as JSON; when the node answers with text it throws "unable
 * to parse node response" and the text is lost. This turns such a reply into
 * the `{ error, reason }` shape callers already treat as an explicit rejection,
 * with the node's own status and text.
 */
export const nodeBroadcastClient = {
  fetch: async (url: string, init?: RequestInit): Promise<Response> => {
    const res = await timedFetch(url, init);
    if (res.ok) return res;
    const text = await res.clone().text();
    try {
      JSON.parse(text);
      return res;
    } catch {
      return new Response(
        JSON.stringify({ error: `HTTP ${res.status} ${res.statusText}`.trim(), reason: text.slice(0, 2000) }),
        { status: res.status, headers: { "Content-Type": "application/json" } }
      );
    }
  },
};

/**
 * The Stacks node this server talks to: the URL saved with
 * set_stacks_api_url, else Hiro's API for the network. Broadcasts and fee
 * estimates use it, the same node the read calls (HiroApiService) use.
 */
export async function stacksNodeClient(
  network: Network
): Promise<{ baseUrl: string; fetch: typeof nodeBroadcastClient.fetch }> {
  const baseUrl = (await getStacksApiUrl()) || getApiBaseUrl(network);
  return { baseUrl, fetch: nodeBroadcastClient.fetch };
}
