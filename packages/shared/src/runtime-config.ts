/** Optional deployment capabilities serialized by the server, validated at use by the browser. */
export interface RuntimeConfigValues {
  /** The browser-reachable server-compile URL (slice 5). */
  compileUrl?: string;
  /** The browser-reachable `ws(s)://` collaboration sync-relay URL. */
  syncUrl?: string;
  /** OIDC auth is active — mirrors the auth-router mount exactly (14-E). */
  auth?: true;
  managedProvider?: { label: string };
  hostedRuns?: { apiPath: string; accountPath?: string };
  hostedStorage?: true;
  /** People may connect a project to the hosted connector (ADR-0033). */
  hostedConnector?: true;
  /** Every project is kept on the server unless opted out (ADR-0035). */
  serverCopy?: true;
  managedSharing?: true;
}
