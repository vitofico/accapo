/// <reference types="vite/client" />

declare module "*.typ?raw" {
  const src: string;
  export default src;
}

/**
 * Serve-time runtime config (roadmap #5 slice 5 + 14-E), injected by
 * apps/web-server via a same-origin `/config.js` (`window.__GALLEY_CONFIG__ =
 * {…};`) when the operator sets `GALLEY_COMPILE_URL` and/or enables OIDC auth.
 * Absent in dev / `vite preview` / web-only deploys. OPERATOR config, trusted like build-time env — but consumers must
 * still treat the SHAPE as untrusted (read defensively) and pass any URL through
 * `validateCompileUrl` before use (see compiler-assets.ts).
 */
type GalleyRuntimeConfig = Readonly<import("@galley/shared").RuntimeConfigValues>;

interface Window {
  /** Present only when the runtime web-server injected `/config.js`. */
  readonly __GALLEY_CONFIG__?: GalleyRuntimeConfig;
}
