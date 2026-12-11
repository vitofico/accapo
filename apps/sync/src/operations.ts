import {
  operationalResponse,
  type OperationalEndpoints,
} from "@galley/persistence";
export interface SyncOperations {
  checkReadiness?: () => Promise<boolean>;
  isDraining?: () => boolean;
  operations?: OperationalEndpoints;
}
/** Kept independent of sockets so degraded-storage behavior is testable deterministically. */
export async function syncOperationalResponse(
  path: string,
  authorization: string | undefined,
  options: SyncOperations,
  metrics: () => Record<string, number>,
): Promise<Response> {
  if (path === "/readyz") {
    const ready = options.checkReadiness
      ? await options.checkReadiness().catch(() => false)
      : true;
    const ok = ready && !options.isDraining?.();
    return Response.json(
      { ok },
      { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
    );
  }
  return (
    (await operationalResponse(path, authorization, {
      ...options.operations,
      metrics,
    })) ?? new Response(null, { status: 404 })
  );
}
