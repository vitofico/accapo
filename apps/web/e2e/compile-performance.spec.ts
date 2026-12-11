import { test, expect } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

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
    const source = Array.from(
      { length: pages },
      (_, i) =>
        `= Section ${i + 1}\nText with $x^2$.\n${i < pages - 1 ? "#pagebreak()" : ""}`,
    ).join("\n");
    // Keep the edit and visible proof on the same page. Filling the whole
    // editor on each iteration follows the caret to the last page, where
    // page one is intentionally absent from a windowed long-document proof.
    await editor.fill(source);
    await expect(page.getByTestId("status")).toHaveText(
      new RegExp(`\\b${pages} page\\(s\\)`),
      { timeout: 90_000 },
    );
    const coldMs = Date.now() - coldStart;
    const durations: number[] = [];
    for (let i = 0; i < 5; i++) {
      const marker = `RevisionMarker${pages}Number${i}`;
      await editor.press("ControlOrMeta+End");
      const start = Date.now();
      await page.keyboard.insertText(`\n${marker}\n`);
      await expect(page.getByTestId("preview")).toContainText(marker);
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
      p50: sorted[2],
      p95: sorted[4],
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
