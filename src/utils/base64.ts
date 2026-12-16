import { z } from "zod";

/**
 * Strict standard base64 (RFC 4648 §4, padded). Node's Buffer.from(s, "base64")
 * silently drops characters outside the alphabet, so an invalid string still
 * decodes to some bytes; inscribing those bytes spends real BTC on content the
 * caller never meant. Validate before decoding.
 */
/** Valid when decoding and re-encoding gives back the exact string (so padding and alphabet are canonical). */
function isCanonicalBase64(s: string): boolean {
  return Buffer.from(s, "base64").toString("base64") === s;
}

export const base64ContentSchema = z
  .string()
  .min(1, "Content must not be empty")
  .refine(isCanonicalBase64, "Content must be valid padded base64 (A-Z, a-z, 0-9, +, /, =)");
