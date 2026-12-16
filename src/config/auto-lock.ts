/**
 * Longest wallet auto-lock a Node timer can hold: setTimeout takes at most
 * 2^31-1 ms and fires after 1 ms past that, which would lock the wallet at once.
 */
export const MAX_AUTO_LOCK_MINUTES = Math.floor((2 ** 31 - 1) / 60_000);
