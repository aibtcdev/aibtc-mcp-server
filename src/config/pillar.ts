// Pillar API configuration
export const PILLAR_API_URL = process.env.PILLAR_API_URL || "https://pillar-be.vercel.app";
// Public default key: rate-limited per IP on the backend, same model as Hiro's public API tier.
// Set PILLAR_API_KEY env var for higher limits.
export const PILLAR_PUBLIC_API_KEY = "jc_b058d7f2e0976bd4ee34be3e5c7ba7ebe45289c55d3f5e45f666ebc14b7ebfd0"; // gitleaks:allow
/** Key sent to the Pillar API: the user's own, else the public default. */
export const PILLAR_API_KEY = process.env.PILLAR_API_KEY || PILLAR_PUBLIC_API_KEY;
/**
 * The user's own PILLAR_API_KEY, or "" when unset. Signing-key passwords are
 * derived from this, never from PILLAR_API_KEY: the public default is not a secret.
 */
export const PILLAR_USER_API_KEY = process.env.PILLAR_API_KEY || "";

/**
 * Pillar wallets and the contracts they call are on Stacks mainnet, whatever
 * NETWORK says, so reads and confirmation waits for them go to mainnet.
 */
export const PILLAR_NETWORK = "mainnet" as const;
