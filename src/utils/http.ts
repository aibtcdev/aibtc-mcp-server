/**
 * fetch with a time limit. Node's fetch waits up to 5 minutes for headers,
 * far past the ~60 s an MCP client waits for a tool, so a stuck host would
 * hold the call with no answer. The limit covers reading the body too. A
 * caller's own signal wins.
 */
export const DEFAULT_HTTP_TIMEOUT_MS = 30_000;

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export async function timedFetch(
  url: string | URL,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS
): Promise<Response> {
  const u = new URL(url);
  const what = `${init?.method ?? "GET"} ${u.origin}${u.pathname}`;
  const seconds = timeoutMs / 1000;
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (isTimeout(error)) throw new Error(`${what} did not answer within ${seconds} s`);
    throw error;
  }
  // A body still arriving at the limit fails when it is read; say so.
  for (const method of ["json", "text", "arrayBuffer"] as const) {
    if (typeof res[method] !== "function") continue;
    const read = res[method].bind(res) as () => Promise<unknown>;
    Object.defineProperty(res, method, {
      value: async () => {
        try {
          return await read();
        } catch (error) {
          if (isTimeout(error)) throw new Error(`${what} did not finish sending its answer within ${seconds} s`);
          throw error;
        }
      },
    });
  }
  return res;
}
