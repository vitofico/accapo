import { test, expect } from "@playwright/test";
import { skipDemoSeed } from "./app-helpers.js";
test("organizes only a selected subset of 200 projects and restores a saved combined filter", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await page.goto("/library");
  await expect(page.getByTestId("library-empty")).toBeVisible();
  await page.evaluate(async () => {
    const userId = JSON.parse(
      localStorage.getItem("galley.localProfile")!,
    ).userId;
    const db = await new Promise<IDBDatabase>((ok, fail) => {
      const r = indexedDB.open("galley-registry-v1");
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    await new Promise<void>((ok, fail) => {
      const tx = db.transaction(["projects", "members"], "readwrite");
      for (let i = 0; i < 200; i++) {
        const id = `bulk-${i}`;
        tx.objectStore("projects").put({
          id,
          name: `Synthetic ${String(i).padStart(3, "0")}`,
          ownerId: userId,
          tags: [i < 20 ? "work" : "other"],
          schemaVersion: 1,
        });
        tx.objectStore("members").put({
          key: `${id}\u0000${userId}`,
          projectId: id,
          userId,
          role: "owner",
        });
      }
      tx.oncomplete = () => ok();
      tx.onabort = () => fail(tx.error);
    });
    db.close();
  });
  await page.reload();
  await expect(page.getByTestId("project-card")).toHaveCount(200);
  await page.getByTestId("library-search").fill("Synthetic 00");
  await page.getByTestId("tag-filter-chip").filter({ hasText: "work" }).click();
  await expect(page.getByTestId("project-card")).toHaveCount(10);
  await page.locator(".library-views summary").click();
  await page.getByLabel("New view name").fill("Review ten");
  await page.getByRole("button", { name: "Save view", exact: true }).click();
  await page.getByLabel("Select Synthetic 001", { exact: true }).focus();
  await page.keyboard.press("Space");
  await page.getByLabel("Select Synthetic 003", { exact: true }).check();
  await page.getByLabel("Tag selected projects").fill("reviewed");
  await page.getByRole("button", { name: "Add tag", exact: true }).click();
  await expect(page.getByTestId("library-notice")).toContainText("2 of 2");
  // A completion notice means the next selection can safely begin.
  for (const id of ["001", "003"]) {
    const checkbox = page.getByLabel(`Select Synthetic ${id}`, { exact: true });
    await expect(checkbox).toBeEnabled();
    await expect(checkbox).not.toBeChecked();
  }
  await page.getByLabel("Select Synthetic 001", { exact: true }).check();
  await page.getByLabel("Select Synthetic 003", { exact: true }).check();
  await page
    .getByRole("button", { name: "Move selected to trash", exact: true })
    .click();
  await expect(
    page.getByRole("group", { name: "Confirm selected trash" }),
  ).toContainText("2 selected");
  await page
    .getByRole("button", { name: "Confirm move to trash", exact: true })
    .click();
  await expect(page.getByTestId("project-card")).toHaveCount(8);
  await page.reload();
  await page.locator(".library-views summary").click();
  await page
    .getByLabel("Saved view", { exact: true })
    .selectOption({ label: "Review ten" });
  await expect(page.getByTestId("library-search")).toHaveValue("Synthetic 00");
  await expect(page.getByTestId("project-card")).toHaveCount(8);
  await page.getByTestId("show-archived").check();
  await expect(page.getByTestId("project-card")).toHaveCount(10);
  const archived = page.locator(
    '[data-testid="project-card"][data-archived="true"]',
  );
  await expect(archived).toHaveCount(2);
  await expect(archived.first().getByTestId("project-tag")).toHaveText([
    "work",
    "reviewed",
  ]);
});
