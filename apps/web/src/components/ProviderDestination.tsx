import type { ProviderConfig } from "@galley/shared";
import { endpointDestination, privacyStatement } from "@galley/agent";

/** Place next to the in-browser model Send action; null is the offline demo. */
export function ProviderDestination({
  config,
}: {
  config: ProviderConfig | null;
}) {
  return (
    <p className="agent-destination" data-testid="agent-destination">
      {config
        ? privacyStatement(config)
        : "Demo runs on this device. No document context is sent to a model service."}
    </p>
  );
}

/** Hosted execution is a separate transport; browser provider settings do not apply. */
export function HostedRunDestination({ apiPath }: { apiPath: string }) {
  let host: string | null = null;
  try {
    if (typeof window !== "undefined") {
      host = endpointDestination(
        new URL(apiPath, window.location.origin).href,
      ).host;
    }
  } catch {
    // No raw URL fallback: configuration can contain sensitive URL components.
  }
  return (
    <p className="agent-destination" data-testid="hosted-run-destination">
      Document snapshots and requests go to the hosted run service
      {host ? ` (${host})` : ""}, then to its configured model provider. Verify
      the service’s operator and data policy.
    </p>
  );
}
