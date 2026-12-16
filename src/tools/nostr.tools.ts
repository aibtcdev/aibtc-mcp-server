import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import WebSocket from "ws";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { getWalletManager } from "../services/wallet-manager.js";
import {
  finalizeEvent,
  getPublicKey,
  type EventTemplate,
  type VerifiedEvent,
} from "nostr-tools/pure";
import * as nip19 from "nostr-tools/nip19";
import { SimplePool, useWebSocketImplementation } from "nostr-tools/pool";
import type { Filter } from "nostr-tools/filter";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol"];
const WS_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

function deriveNostrKeys(): { sk: Uint8Array; pubkey: string; npub: string } {
  const walletManager = getWalletManager();
  const account = walletManager.getActiveAccount();
  if (!account) {
    throw new Error("Wallet is not unlocked. Use wallet_unlock first.");
  }
  if (!account.nostrPrivateKey) {
    throw new Error("Nostr private key not available. Re-unlock your wallet.");
  }
  const sk = account.nostrPrivateKey;
  const pubkey = getPublicKey(sk);
  const npub = nip19.npubEncode(pubkey);
  return { sk, pubkey, npub };
}

function resolveHexPubkey(input: string): string {
  if (input.startsWith("npub")) {
    const decoded = nip19.decode(input);
    return decoded.data as string;
  }
  return input;
}

useWebSocketImplementation(WebSocket);

export function createPool(): SimplePool {
  // nostr-tools defaults to Node's built-in WebSocket, which recurses until
  // the stack overflows when a relay connection fails, crashing the server.
  // The ws package (set below with useWebSocketImplementation) handles it.
  return new SimplePool();
}

/** Run with a relay pool, closing its connections even when the call throws. */
async function withPool<T>(relays: string[], fn: (pool: SimplePool) => Promise<T>): Promise<T> {
  const pool = createPool();
  try {
    return await fn(pool);
  } finally {
    pool.close(relays);
  }
}

async function publishToRelays(
  pool: SimplePool,
  event: VerifiedEvent,
  relays: string[]
): Promise<Record<string, string>> {
  const results: Record<string, string> = {};
  await Promise.allSettled(
    relays.map(async (relay) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const pubPromises = pool.publish([relay], event);
        await Promise.race([
          ...pubPromises,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`no answer within ${WS_TIMEOUT_MS / 1000} s`)), WS_TIMEOUT_MS);
          }),
        ]);
        results[relay] = "ok";
      } catch (err: unknown) {
        results[relay] = `error: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        clearTimeout(timer);
      }
    })
  );
  if (!Object.values(results).includes("ok")) {
    throw new Error(
      `No Nostr relay accepted the event: ${Object.entries(results).map(([r, e]) => `${r}: ${e}`).join("; ")}`
    );
  }
  return results;
}

export async function queryRelays(
  pool: SimplePool,
  relays: string[],
  filter: Filter
): Promise<{ events: VerifiedEvent[]; unreachable: string[] }> {
  // Connect first, so a relay that cannot be reached is reported rather
  // than read as "no events".
  const connections = await Promise.allSettled(
    relays.map((url) => pool.ensureRelay(url, { connectionTimeout: WS_TIMEOUT_MS }))
  );
  const unreachable = relays.flatMap((url, i) => {
    const c = connections[i];
    return c.status === "rejected" ? [`${url}: ${c.reason instanceof Error ? c.reason.message : String(c.reason)}`] : [];
  });
  const live = relays.filter((_, i) => connections[i].status === "fulfilled");
  if (live.length === 0) {
    throw new Error(`No Nostr relay could be reached: ${unreachable.join("; ")}`);
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    const events = await Promise.race([
      pool.querySync(live, filter) as Promise<VerifiedEvent[]>,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`No answer from ${live.join(", ")} within ${(WS_TIMEOUT_MS * 2) / 1000} s`)),
          WS_TIMEOUT_MS * 2
        );
      }),
    ]);
    return { events, unreachable };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerNostrTools(server: McpServer): void {
  // -------------------------------------------------------------------------
  // nostr_get_pubkey
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_get_pubkey",
    {
      description:
        "Derive the Nostr public key from the active wallet. " +
        "Uses the NIP-06 derivation path (m/44'/1237'/0'/0/0). " +
        "Returns both hex pubkey and npub (bech32) formats. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { pubkey, npub } = deriveNostrKeys();
        return createJsonResponse({ pubkey, npub });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_post
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_post",
    {
      description:
        "Publish a short-text note (kind:1) to Nostr relays. " +
        "Optionally include hashtag tags and specify target relays. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        content: z.string().describe("The note content to publish."),
        tags: z
          .string()
          .optional()
          .describe(
            "Comma-separated hashtags to include (e.g., 'bitcoin,nostr,aibtc'). " +
              "Do not include the '#' prefix."
          ),
        relays: z
          .array(z.string().url())
          .optional()
          .describe(
            `Relay URLs to publish to. Defaults to ${DEFAULT_RELAYS.join(", ")}.`
          ),
      }),
    },
    async ({ content, tags, relays }) => {
      try {
        const { sk } = deriveNostrKeys();
        const targetRelays = relays && relays.length > 0 ? relays : DEFAULT_RELAYS;

        const hashtagTags: string[][] = tags
          ? tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean)
              .map((t) => ["t", t.toLowerCase()])
          : [];

        const template: EventTemplate = {
          kind: 1,
          created_at: Math.floor(Date.now() / 1000),
          tags: hashtagTags,
          content,
        };

        const event = finalizeEvent(template, sk);
        const publishResults = await withPool(targetRelays, (pool) => publishToRelays(pool, event, targetRelays));

        return createJsonResponse({
          eventId: event.id,
          pubkey: event.pubkey,
          createdAt: event.created_at,
          content: event.content,
          tags: event.tags,
          relays: publishResults,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_read_feed
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_read_feed",
    {
      description:
        "Read recent kind:1 notes from Nostr relays. " +
        "Optionally filter by author pubkey. " +
        "No wallet required.",
      inputSchema: z.object({
        pubkey: z
          .string()
          .optional()
          .describe("Author public key (hex or npub) to filter by."),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Maximum number of notes to return (default: 20)."),
        relay: z
          .string()
          .url()
          .optional()
          .describe("Single relay URL to query. Defaults to all DEFAULT_RELAYS."),
      }),
    },
    async ({ pubkey, limit, relay }) => {
      try {
        const targetRelays = relay ? [relay] : DEFAULT_RELAYS;
        const queryLimit = limit ?? 20;

        const filter: Filter = {
          kinds: [1],
          limit: queryLimit,
        };

        if (pubkey) {
          filter.authors = [resolveHexPubkey(pubkey)];
        }

        const { events, unreachable } = await withPool(targetRelays, (pool) => queryRelays(pool, targetRelays, filter));

        // Sort descending by created_at
        const sorted = events
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, queryLimit)
          .map((e) => ({
            id: e.id,
            pubkey: e.pubkey,
            npub: nip19.npubEncode(e.pubkey),
            createdAt: e.created_at,
            content: e.content,
            tags: e.tags,
          }));

        return createJsonResponse({
            ...(unreachable.length > 0 ? { unreachableRelays: unreachable } : {}),
          count: sorted.length,
          events: sorted,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_search_tags
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_search_tags",
    {
      description:
        "Search Nostr for kind:1 notes matching hashtags using NIP-12 #t filter. " +
        "No wallet required.",
      inputSchema: z.object({
        tags: z
          .string()
          .describe(
            "Comma-separated hashtags to search for (e.g., 'bitcoin,nostr'). " +
              "Do not include the '#' prefix."
          ),
        limit: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Maximum number of notes to return (default: 20)."),
        relay: z
          .string()
          .url()
          .optional()
          .describe("Single relay URL to query. Defaults to all DEFAULT_RELAYS."),
      }),
    },
    async ({ tags, limit, relay }) => {
      try {
        const targetRelays = relay ? [relay] : DEFAULT_RELAYS;
        const queryLimit = limit ?? 20;

        const tagList = tags
          .split(",")
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);

        const filter: Filter = {
          kinds: [1],
          "#t": tagList,
          limit: queryLimit,
        };

        const { events, unreachable } = await withPool(targetRelays, (pool) => queryRelays(pool, targetRelays, filter));

        const sorted = events
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, queryLimit)
          .map((e) => ({
            id: e.id,
            pubkey: e.pubkey,
            npub: nip19.npubEncode(e.pubkey),
            createdAt: e.created_at,
            content: e.content,
            tags: e.tags,
          }));

        return createJsonResponse({
            ...(unreachable.length > 0 ? { unreachableRelays: unreachable } : {}),
          searchTags: tagList,
          count: sorted.length,
          events: sorted,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_get_profile
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_get_profile",
    {
      description:
        "Get a Nostr profile (kind:0 metadata) for any public key. " +
        "No wallet required.",
      inputSchema: z.object({
        pubkey: z
          .string()
          .describe("Public key to look up (hex or npub bech32 format)."),
        relay: z
          .string()
          .url()
          .optional()
          .describe("Single relay URL to query. Defaults to all DEFAULT_RELAYS."),
      }),
    },
    async ({ pubkey, relay }) => {
      try {
        const targetRelays = relay ? [relay] : DEFAULT_RELAYS;
        const hexPubkey = resolveHexPubkey(pubkey);

        const filter: Filter = {
          kinds: [0],
          authors: [hexPubkey],
          limit: 1,
        };

        const { events, unreachable } = await withPool(targetRelays, (pool) => queryRelays(pool, targetRelays, filter));

        if (events.length === 0) {
          return createJsonResponse({
            ...(unreachable.length > 0 ? { unreachableRelays: unreachable } : {}),
            pubkey: hexPubkey,
            npub: nip19.npubEncode(hexPubkey),
            found: false,
            profile: null,
          });
        }

        // Use most recent kind:0 event
        const latest = events.sort((a, b) => b.created_at - a.created_at)[0];
        let profile: Record<string, unknown> = {};
        try {
          profile = JSON.parse(latest.content) as Record<string, unknown>;
        } catch {
          // content was not valid JSON — return as-is
          profile = { raw: latest.content };
        }

        return createJsonResponse({
            ...(unreachable.length > 0 ? { unreachableRelays: unreachable } : {}),
          pubkey: hexPubkey,
          npub: nip19.npubEncode(hexPubkey),
          found: true,
          updatedAt: latest.created_at,
          profile,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_set_profile
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_set_profile",
    {
      description:
        "Update the agent's Nostr profile (kind:0 metadata event). " +
        "Only provided fields are updated; existing fields are preserved by fetching " +
        "the current profile first. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        name: z.string().optional().describe("Display name."),
        about: z.string().optional().describe("Bio / about text."),
        picture: z.string().url().optional().describe("Profile picture URL."),
        banner: z
          .string()
          .url()
          .optional()
          .describe(
            "Header/cover image URL. Displayed above the profile picture in most Nostr clients (Primal, Snort, Damus)."
          ),
        website: z.string().url().optional().describe("Website URL."),
        nip05: z
          .string()
          .optional()
          .describe("NIP-05 identifier (e.g., user@example.com)."),
        relays: z
          .array(z.string().url())
          .optional()
          .describe(
            `Relay URLs to publish to. Defaults to ${DEFAULT_RELAYS.join(", ")}.`
          ),
      }),
    },
    async ({ name, about, picture, banner, website, nip05, relays }) => {
      try {
        const { sk, pubkey } = deriveNostrKeys();
        const targetRelays = relays && relays.length > 0 ? relays : DEFAULT_RELAYS;

        // Fetch existing profile to preserve fields
        // A kind-0 event replaces the whole profile, so publishing without the current
        // fields would erase them: a failed read stops here.
        let existingProfile: Record<string, unknown> = {};
        let existing: VerifiedEvent[];
        try {
          const read = await withPool(targetRelays, (pool) => queryRelays(pool, targetRelays, {
            kinds: [0],
            authors: [pubkey],
            limit: 1,
          }));
          // Every relay we publish to must have been read: the profile may
          // exist only on the one that did not answer.
          if (read.unreachable.length > 0) throw new Error(`unreachable: ${read.unreachable.join("; ")}`);
          existing = read.events;
        } catch (error) {
          throw new Error(
            `Could not read the current Nostr profile from ${targetRelays.join(", ")}: ` +
              `${error instanceof Error ? error.message : String(error)}. Not publishing, since that would replace it with only the new fields.`
          );
        }
        if (existing.length > 0) {
          const latest = existing.sort((a, b) => b.created_at - a.created_at)[0];
          try {
            existingProfile = JSON.parse(latest.content) as Record<string, unknown>;
          } catch (error) {
            throw new Error(
              `The current Nostr profile (event ${latest.id}) is not valid JSON ` +
                `(${error instanceof Error ? error.message : String(error)}). Not publishing, since that would replace it with only the new fields.`
            );
          }
        }

        // Merge: only override fields that were explicitly provided
        const updates: Record<string, unknown> = {};
        if (name !== undefined) updates.name = name;
        if (about !== undefined) updates.about = about;
        if (picture !== undefined) updates.picture = picture;
        if (banner !== undefined) updates.banner = banner;
        if (website !== undefined) updates.website = website;
        if (nip05 !== undefined) updates.nip05 = nip05;

        const mergedProfile = { ...existingProfile, ...updates };

        const template: EventTemplate = {
          kind: 0,
          created_at: Math.floor(Date.now() / 1000),
          tags: [],
          content: JSON.stringify(mergedProfile),
        };

        const event = finalizeEvent(template, sk);
        const publishResults = await withPool(targetRelays, (pool) => publishToRelays(pool, event, targetRelays));

        return createJsonResponse({
          eventId: event.id,
          pubkey: event.pubkey,
          createdAt: event.created_at,
          profile: mergedProfile,
          relays: publishResults,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // -------------------------------------------------------------------------
  // nostr_relay_list
  // -------------------------------------------------------------------------
  server.registerTool(
    "nostr_relay_list",
    {
      description:
        "List the configured default Nostr relay URLs. No wallet required.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        return createJsonResponse({ relays: DEFAULT_RELAYS });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
