// The server targets ES2022 + Node, whose type libraries omit the WebAssembly
// namespace. Keep the two standard runtime operations we need here so importing
// the compiler doesn't add browser globals to Node projects.
declare const compiled: unique symbol;
export interface CompiledModule {
  readonly [compiled]: true;
}

declare const WebAssembly: {
  compile(bytes: Uint8Array): Promise<CompiledModule>;
  compileStreaming?(response: Response): Promise<CompiledModule>;
};

export function compileWasm(bytes: Uint8Array): Promise<CompiledModule> {
  return WebAssembly.compile(bytes);
}

/** Fetch a bundled asset, calling `onProgress` while its bytes arrive. Reads a
 * clone, so the caller still gets the original response to stream. */
export async function fetchAsset(
  url: string,
  missing: string,
  onProgress?: () => void,
) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(missing);
  const reader = onProgress && response.clone().body?.getReader();
  if (reader)
    void (async () => {
      while (!(await reader.read()).done) onProgress();
    })().catch(() => {}); // The caller's own copy reports a broken download.
  return response;
}

export async function fetchModule(url: string, onProgress?: () => void) {
  const response = await fetchAsset(
    url,
    "Bundled compiler module unavailable",
    onProgress,
  );
  // A static host without the exact WASM MIME type still supports byte loading.
  if (
    WebAssembly.compileStreaming &&
    response.headers.get("content-type") === "application/wasm"
  ) {
    return WebAssembly.compileStreaming(response);
  }
  return new Uint8Array(await response.arrayBuffer());
}
