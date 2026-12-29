import { useRef, useState } from "react";

/** After this long a silent service counts as out of reach. */
export const LOOKUP_TIMEOUT_MS = 30_000;

/** A `fetch` whose requests end with `signal` or when the service stays silent. */
export function lookupFetch(
  fetchImpl: typeof fetch,
  signal: AbortSignal,
): typeof fetch {
  return (input, init) => {
    const request = new AbortController();
    const stop = () => request.abort();
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    // Not cleared by the first answer: reading the body can hang as well.
    setTimeout(
      () => request.abort(new Error("The service did not answer in time.")),
      LOOKUP_TIMEOUT_MS,
    );
    return fetchImpl(input, { ...init, signal: request.signal });
  };
}

/** One network lookup at a time, which the reader can cancel. */
export function useLookup(fetchImpl: typeof fetch) {
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const cancel = () => {
    current.current?.abort();
    current.current = null;
    setBusy(false);
  };
  /** The result, or undefined for a lookup that was cancelled. */
  const run = async <T>(
    task: (fetchImpl: typeof fetch) => Promise<T>,
  ): Promise<T | undefined> => {
    cancel();
    const own = new AbortController();
    current.current = own;
    setBusy(true);
    try {
      const result = await task(lookupFetch(fetchImpl, own.signal));
      return current.current === own ? result : undefined;
    } catch (error) {
      if (current.current === own) throw error;
      return undefined;
    } finally {
      if (current.current === own) cancel();
    }
  };
  return { busy, run, cancel };
}
