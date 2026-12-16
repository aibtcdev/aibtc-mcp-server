import { z } from "zod";

/**
 * Strict standard base64 (RFC 4648 §4, padded). Node's Buffer.from(s, "base64")
 * silently drops characters outside the alphabet, so an invalid string still
 * decodes to some bytes; inscribing those bytes spends real BTC on content the
 * caller never meant. Validate before decoding.
 */
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const base64ContentSchema = z
  .string()
  .min(1, "Content must not be empty")
  .regex(BASE64_RE, "Content must be valid padded base64 (A-Z, a-z, 0-9, +, /, =)");
