/** A failure this server found in another service's answer. The text is ours, so it can be logged. */
export class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * One log line for a request that failed on the server side, so the operator can
 * find the cause behind the fixed answer the browser gets. `cause` is an HTTP
 * status, a fixed text or the caught error. The message of a caught error is never
 * logged: network errors can hold an internal service address.
 */
export function logFailure(what: string, cause: unknown): void {
  // eslint-disable-next-line no-console
  console.error(`[galley/web-server] ${what} failed: ${describe(cause)}`);
}

function describe(cause: unknown): string {
  if (typeof cause === "number") return `HTTP ${cause}`;
  if (typeof cause === "string") return cause;
  if (cause instanceof UpstreamError) return cause.message;
  if (!(cause instanceof Error)) return "unknown error";
  const inner = cause.cause as { code?: unknown } | undefined;
  const code = (cause as { code?: unknown }).code ?? inner?.code;
  return typeof code === "string" ? `${cause.name} ${code}` : cause.name;
}
