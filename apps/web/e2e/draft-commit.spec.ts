import { test, expect, type Page } from "@playwright/test";
import { gotoEditor } from "./app-helpers.js";

/** Faults the real draft transaction after request success, not a mock store. */
async function installWriteFault(page: Page) {
  await page.evaluate(() => {
    const control = { mode: "none", active: false, release: false };
    (window as unknown as { draftFault: typeof control }).draftFault = control;
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (
      value: unknown,
      key?: IDBValidKey,
    ) {
      const request =
        key === undefined
          ? original.call(this, value)
          : original.call(this, value, key);
      if (
        this.name !== "updates" ||
        !this.transaction.db.name.startsWith("galley-local-project-v1-") ||
        control.mode === "none"
      )
        return request;
      const mode = control.mode;
      control.mode = "none";
      control.active = true;
      const transaction = this.transaction;
      request.addEventListener("success", () => {
        if (mode === "abort") {
          transaction.abort();
          return;
        }
        const hold = () => {
          if (control.release) return;
          const keepAlive = this.get(0);
          keepAlive.onsuccess = hold;
        };
        hold();
      });
      return request;
    };
  });
}
async function arm(page: Page, mode: string) {
  await page.evaluate((next) => {
    const control = (
      window as unknown as { draftFault: { mode: string; release: boolean } }
    ).draftFault;
    control.mode = next;
    control.release = false;
  }, mode);
}

test("Saved waits for a delayed transaction commit and that revision survives reload", async ({
  page,
}) => {
  await gotoEditor(page);
  const badge = page.getByTestId("save-state");
  await expect(badge).toHaveAttribute("data-state", "saved");
  await installWriteFault(page);
  await arm(page, "hold");
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" delayed-draft-marker");
  // Deliberately exceed the old debounce while the native transaction is open.
  await page.waitForTimeout(850);
  await expect(badge).toHaveAttribute("data-state", "saving");
  await page.evaluate(() => {
    (
      window as unknown as { draftFault: { release: boolean } }
    ).draftFault.release = true;
  });
  await expect(badge).toHaveAttribute("data-state", "saved");
  await page.reload();
  await expect(editor).toContainText("delayed-draft-marker");
  await expect(badge).toHaveAttribute("data-state", "saved");
});

test("an aborted draft commit warns, exports, and retries the whole current draft", async ({
  page,
}) => {
  await gotoEditor(page);
  const badge = page.getByTestId("save-state");
  await expect(badge).toHaveAttribute("data-state", "saved");
  await installWriteFault(page);
  await arm(page, "abort");
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" aborted-draft-marker");
  await expect(badge).toHaveAttribute("data-state", "at-risk");
  await expect(page.getByTestId("at-risk-banner")).toBeVisible();
  await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("at-risk-backup").click(),
  ]);
  await page.getByTestId("retry-draft-save").click();
  await expect(badge).toHaveAttribute("data-state", "saved");
  await expect(page.getByTestId("at-risk-banner")).toHaveCount(0);
  await page.reload();
  await expect(editor).toContainText("aborted-draft-marker");
});

test("legacy y-indexeddb v1 updates and custom records remain readable after acknowledged writes", async ({
  page,
}) => {
  const { CollabProject } = await import("@galley/collab");
  const Y = await import("yjs");
  const legacy = new CollabProject();
  const author = { kind: "human", userId: "legacy" } as const;
  const main = legacy.create(
    "/main.typ",
    "= Legacy draft\nExisting work.",
    author,
  );
  legacy.setMain(main, author);
  const update = Array.from(Y.encodeStateAsUpdate(legacy.doc));
  legacy.destroy();
  await page.goto("/");
  await page.evaluate(
    (bytes) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(
          "galley-local-project-v1-legacy-draft",
          1,
        );
        request.onupgradeneeded = () => {
          request.result.createObjectStore("updates", { autoIncrement: true });
          request.result.createObjectStore("custom");
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const transaction = db.transaction(
            ["updates", "custom"],
            "readwrite",
          );
          transaction.objectStore("updates").add(new Uint8Array(bytes));
          transaction.objectStore("custom").put("preserved", "legacy-setting");
          transaction.oncomplete = () => {
            db.close();
            resolve();
          };
          transaction.onabort = () => reject(transaction.error);
        };
      }),
    update,
  );
  await gotoEditor(page, { id: "legacy-draft" });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await expect(editor).toContainText("Existing work.");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" Continued.");
  await expect(page.getByTestId("save-state")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await page.reload();
  await expect(editor).toContainText("Existing work. Continued.");
  const setting = await page.evaluate(
    () =>
      new Promise<unknown>((resolve) => {
        const request = indexedDB.open(
          "galley-local-project-v1-legacy-draft",
          1,
        );
        request.onsuccess = () => {
          const db = request.result;
          const read = db
            .transaction("custom", "readonly")
            .objectStore("custom")
            .get("legacy-setting");
          read.onsuccess = () => {
            db.close();
            resolve(read.result);
          };
        };
      }),
  );
  expect(setting).toBe("preserved");
});
