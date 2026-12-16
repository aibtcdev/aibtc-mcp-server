/**
 * Spend caps for automatic x402 / L402 payments, and the invoice decoding the
 * L402 cap is checked against.
 */
import { decode as decodeBolt11 } from "light-bolt11-decoder";

/**
 * Maximum Lightning invoice amount (in sats) the L402 interceptor will pay
 * without user confirmation. Overridable via the L402_MAX_SATS_PER_INVOICE env
 * var. Defaults to 10_000 sats (~$5 at $50k/BTC) — a malicious server can
 * return a BOLT-11 invoice for an arbitrary amount, so this cap bounds the
 * blast radius when the Lightning wallet is unlocked.
 *
 * If the env var is set to a non-numeric, non-finite, or non-positive value,
 * we log a warning to stderr and fall back to the default — `Number(undefined)`
 * is NaN, and `amountSats > NaN` is always false, which would silently disable
 * the cap and allow arbitrary-amount invoices through.
 */
const DEFAULT_L402_MAX_SATS = 10000;
export function parseSatsCap(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(
      `[L402] Invalid ${envName}="${raw}", falling back to ${fallback}`
    );
    return fallback;
  }
  return parsed;
}
export const L402_MAX_SATS_PER_INVOICE = parseSatsCap(
  "L402_MAX_SATS_PER_INVOICE",
  DEFAULT_L402_MAX_SATS
);

/**
 * Decode the parts of an L402 BOLT-11 invoice this client acts on.
 * `amountSats` is 0 for an amountless invoice (which is never paid).
 * Throws when the invoice cannot be decoded.
 */
export function decodeL402Invoice(invoice: string): {
  amountSats: number;
  description?: string;
} {
  let decoded: ReturnType<typeof decodeBolt11>;
  try {
    decoded = decodeBolt11(invoice);
  } catch (decodeErr) {
    throw new Error(
      `BOLT-11 invoice could not be decoded: ${decodeErr instanceof Error ? decodeErr.message : String(decodeErr)}`
    );
  }
  // light-bolt11-decoder reports the amount in millisats as a string on the
  // "amount" section; amountless invoices have no (or a zero) amount section.
  const amountSection = decoded.sections.find(
    (s): s is { name: "amount"; letters: string; value: string } => s.name === "amount"
  );
  const amountMsat = amountSection?.value ? BigInt(amountSection.value) : 0n;
  const descriptionSection = decoded.sections.find((s) => s.name === "description");
  const description =
    descriptionSection && "value" in descriptionSection && typeof descriptionSection.value === "string"
      ? descriptionSection.value
      : undefined;
  // Round up: the cap, the spend meter and the quote must not under-count a
  // fractional-sat amount, and a sub-sat invoice is not "amountless".
  return {
    amountSats: Number((amountMsat + 999n) / 1000n),
    ...(description && { description }),
  };
}

/**
 * Per-payment caps for the Stacks x402 interceptor, mirroring the L402 cap
 * above: a malicious endpoint can demand an arbitrary amount in its 402
 * response and an autoApprove'd call would pay it, bounded only by wallet
 * balance. Known registry endpoints cost at most 0.02 STX / 100 sats, so the
 * defaults leave generous headroom. Overridable via env vars.
 */
export const X402_MAX_USTX_PER_PAYMENT = parseSatsCap(
  "X402_MAX_USTX_PER_PAYMENT",
  1_000_000 // 1 STX
);
export const X402_MAX_SATS_PER_PAYMENT = parseSatsCap(
  "X402_MAX_SATS_PER_PAYMENT",
  10_000
);
