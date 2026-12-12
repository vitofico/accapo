/* Vite prepends static [path, sha256] pairs and the bundle id. Only the
 * local deployment requests installation. Never cache real navigation,
 * configuration, package, account, or user responses. */
const base = self.registration.scope;
const prefix = "accapo-static:" + base + ":";
const name = prefix + version;
const files = new Map(
  assets.map(([path, digest]) => [new URL(path, base).href, digest]),
);
const shell = new URL("index.html", base).href;
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(name);
      try {
        for (const [url, digest] of files) {
          const response = await fetch(url, {
            cache: "no-store",
            credentials: "omit",
            redirect: "error",
          });
          if (!response.ok) throw new Error("Missing offline file");
          const data = await response.arrayBuffer();
          const hash = new Uint8Array(
            await crypto.subtle.digest("SHA-256", data),
          );
          const actual = Array.from(hash, (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          if (digest !== actual) throw new Error("Inconsistent offline bundle");
          const headers = new Headers(response.headers);
          headers.delete("content-encoding");
          headers.delete("content-length");
          await cache.put(url, new Response(data, { headers }));
        }
        await self.skipWaiting();
      } catch (error) {
        await caches.delete(name);
        throw error;
      }
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      for (const key of await caches.keys()) {
        if (key.startsWith(prefix) && key !== name) await caches.delete(key);
      }
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET" || !req.url.startsWith(base)) return;
  const path = req.url.slice(base.length).split("?")[0];
  const navigate =
    req.mode === "navigate" &&
    /^(?:|index\.html|library\/?|p\/[^/]+\/?|settings(?:\/whats-new)?\/?)$/.test(
      path,
    );
  if (!navigate && !files.has(req.url)) return;
  event.respondWith(
    (async () => {
      // Network-first preserves the live auth shell when a host adds services.
      try {
        return await fetch(req);
      } catch (error) {
        const cached = await (
          await caches.open(name)
        ).match(navigate ? shell : req.url);
        if (!cached) throw error;
        return cached;
      }
    })(),
  );
});
self.addEventListener("message", (event) => {
  if (event.data !== "offline-ready") return;
  event.waitUntil(
    (async () => {
      const keys = new Set(
        (await (await caches.open(name)).keys()).map((req) => req.url),
      );
      event.ports[0]?.postMessage(
        [...files.keys()].every((url) => keys.has(url)),
      );
    })(),
  );
});
