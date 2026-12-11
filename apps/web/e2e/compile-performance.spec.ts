import { test, expect } from "@playwright/test";
import { openFilesDock } from "./files-dock.js";
import { gotoEditor } from "./app-helpers.js";

test.use({ launchOptions: { args: ["--enable-precise-memory-info"] } });

// Matched-runner measurements, not universal timing assertions. Run BENCH=1.
test("records edit-to-proof p50/p95 and sampled browser JS heap", async ({
  page,
}, info) => {
  test.skip(process.env.BENCH !== "1", "Opt-in performance measurement");
  test.setTimeout(300_000);
  const rows: unknown[] = [];
  for (const pages of [2, 10, 200]) {
    const coldStart = Date.now();
    await gotoEditor(page, { id: `perf-${pages}` });
    const editor = page.locator(".cm-content").first();
    await expect(editor).toBeVisible();
    await page.evaluate(() => {
      const target = window as unknown as {
        __perfHeap?: { max: number; timer: number };
      };
      const memory = () =>
        (performance as Performance & { memory?: { usedJSHeapSize: number } })
          .memory?.usedJSHeapSize ?? 0;
      if (target.__perfHeap) clearInterval(target.__perfHeap.timer);
      target.__perfHeap = {
        max: memory(),
        timer: window.setInterval(() => {
          if (target.__perfHeap)
            target.__perfHeap.max = Math.max(target.__perfHeap.max, memory());
        }, 20),
      };
    });
    if (pages === 10) {
      await openFilesDock(page);
      await page.getByTestId("upload-binary-input").setInputFiles({
        name: "sample.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
          "base64",
        ),
      });
      await expect(
        page.getByText("sample.png", { exact: false }).first(),
      ).toBeVisible();
    }
    const illustration =
      pages === 10 ? '\n#image("/sample.png", width: 1cm)' : "";
    const source = Array.from(
      { length: pages },
      (_, i) =>
        `= Section ${i + 1}\nText with $x^2$.${illustration}\n${i < pages - 1 ? "#pagebreak()" : ""}`,
    ).join("\n");
    // Keep the edit and visible proof on the same page. Filling the whole
    // editor on each iteration follows the caret to the last page, where
    // page one is intentionally absent from a windowed long-document proof.
    await editor.fill(source);
    await expect(page.getByTestId("status")).toHaveText(
      new RegExp(`\\b${pages} page\\(s\\)`),
      { timeout: 90_000 },
    );
    if (pages === 10)
      await expect(
        page.locator('[data-testid="preview"] image').first(),
      ).toBeAttached();
    const coldMs = Date.now() - coldStart;
    const durations: number[] = [];
    for (let i = 0; i < 10; i++) {
      const marker = `RevisionMarker${pages}Number${i}`;
      await editor.press("ControlOrMeta+End");
      const start = Date.now();
      await page.keyboard.insertText(`\n${marker}\n`);
      // Poll on animation frames. Playwright assertion backoff can otherwise
      // quantize measured latency into jumps of several hundred milliseconds.
      await page.waitForFunction(
        (text) =>
          document
            .querySelector('[data-testid="preview"]')
            ?.textContent?.includes(text),
        marker,
        { timeout: 30_000, polling: "raf" },
      );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      durations.push(Date.now() - start);
    }
    const memory = await page.evaluate(() => {
      const target = window as unknown as {
        __perfHeap?: { max: number; timer: number };
      };
      if (target.__perfHeap) clearInterval(target.__perfHeap.timer);
      return target.__perfHeap?.max ?? null;
    });
    const sorted = [...durations].sort((a, b) => a - b);
    rows.push({
      pages,
      coldMs,
      elapsedIncludingBootMs: Date.now() - coldStart,
      samples: durations,
      p50: sorted[4],
      p95: sorted[9],
      sampledJsHeapHighWater: memory,
      mountedPages: await page
        .locator('[data-testid="virtual-preview-pages"] > [data-page-number]')
        .count(),
    });
  }
  console.log("edit-to-proof", JSON.stringify(rows));
  await info.attach("edit-to-proof.json", {
    body: JSON.stringify(
      {
        rows,
        limits:
          "JS heap only, not worker WASM or browser-process RSS; no timing gate. Capture full process RSS with an external matched-runner monitor.",
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
});
