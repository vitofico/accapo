import { libraryCacheKey, libraryProjectPrefix } from "./library-activity.js";
import { IndexeddbKeyValueBackend } from "./idb-project-store.js";
import { browserRasterize, splitSvgPages } from "./export-raster.js";

// Thumbnails are disposable browser-local PNGs. Keep them out of the project
// registry, replica protocol and document backups, and read only visible rows.
const store = "thumbnails";
const cache = new IndexeddbKeyValueBackend(
  "galley-library-thumbnails",
  undefined,
  [{ name: store, keyPath: "id" }],
);

async function saveLibraryThumbnail(
  key: string,
  svg: string,
  signal: AbortSignal,
): Promise<void> {
  const page = splitSvgPages(svg, 1)[0];
  if (!page || !(page.widthPt > 0 && page.heightPt > 0)) return;
  const scale = 160 / Math.max(page.widthPt, page.heightPt);
  const png = await browserRasterize(
    page.svg,
    Math.max(1, Math.round(page.widthPt * scale)),
    Math.max(1, Math.round(page.heightPt * scale)),
  );
  if (!signal.aborted)
    await cache.put(store, key, {
      id: key,
      png: new Blob([new Uint8Array(png)], { type: "image/png" }),
    });
}

// Keep the newest successful render queued even when the author immediately
// returns to the library. A new compile supersedes the older pending thumbnail.
const pending = new Map<
  string,
  { controller: AbortController; done: Promise<void> }
>();

export function queueLibraryThumbnail(
  id: string,
  scope: string,
  svg: string,
): void {
  const key = libraryCacheKey(id, scope);
  pending.get(key)?.controller.abort();
  const controller = new AbortController();
  const { signal } = controller;
  const done = new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 750);
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  })
    .then(async () => {
      if (!signal.aborted) await saveLibraryThumbnail(key, svg, signal);
    })
    .catch(() => {})
    .finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key);
    });
  pending.set(key, { controller, done });
}

export async function loadLibraryThumbnail(
  id: string,
  scope: string,
): Promise<Blob | undefined> {
  const key = libraryCacheKey(id, scope);
  await pending.get(key)?.done;
  const thumbnail = await cache.get<{ png: Blob }>(store, key);
  return thumbnail?.png;
}

export async function forgetLibraryThumbnail(id: string): Promise<void> {
  const prefix = libraryProjectPrefix(id);
  for (const [key, job] of pending) {
    if (key.startsWith(prefix)) job.controller.abort();
  }
  await cache.delete(store, IDBKeyRange.bound(prefix, prefix + "\uffff"));
}
