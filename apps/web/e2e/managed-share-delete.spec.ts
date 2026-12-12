import { expect, test } from "@playwright/test";
import {
  createNamedLibraryProject,
  skipDemoSeed,
  suppressCoachOverlay,
} from "./app-helpers.js";

test.use({ baseURL: "http://localhost:4179" });

test("a project stays in the library until its share revocation is confirmed", async ({
  context,
  page,
}) => {
  await test.step("Sign in", async () => {
    await skipDemoSeed(page);
    await suppressCoachOverlay(page);
    await page.goto("/");
    await page.getByTestId("auth-signin-button").click();
    await expect(page.getByTestId("library-controls")).toBeVisible();
  });

  const name = "Shared deletion test";
  const card = page.getByTestId("project-card").filter({ hasText: name });
  const { projectId, staleTab } =
    await test.step("Create a project and leave an editor tab open", async () => {
      await createNamedLibraryProject(page, name);
      const projectId = (await card.getAttribute("data-project-id"))!;
      const staleTab = await context.newPage();
      await staleTab.goto(`/p/${encodeURIComponent(projectId)}`);
      await staleTab.getByTestId("share-button").click();
      await expect(staleTab.getByTestId("start-share")).toBeVisible();
      return { projectId, staleTab };
    });

  await test.step("Create a live invitation in the other tab", async () => {
    await card.getByTestId("open-project").click();
    await page.getByTestId("share-button").click();
    await page.getByTestId("start-share").click();
    await expect(page.getByTestId("share-link")).toBeVisible();
    await page.getByTestId("open-library").click();
  });

  await card.getByTestId("project-menu").click();
  await card.getByTestId("delete-project").click();
  await card.getByTestId("delete-project-confirm").click();
  await page.getByTestId("show-archived").check();

  const deleteFromLibrary = async () => {
    if (!(await card.getByTestId("delete-confirm").isVisible())) {
      await card.getByTestId("project-menu").click();
      await card.getByTestId("delete-project").click();
    }
    const remote = card.getByRole("checkbox", { name: /Also revoke sharing/ });
    if (!(await remote.isChecked())) await remote.check();
    await expect(remote).toBeChecked();
    await card.getByTestId("delete-project-confirm").click();
  };
  const revokePath = "**/auth/capability-rooms/shares/revoke";
  await test.step("Keep the project when the server is unavailable", async () => {
    await page.route(revokePath, (route) =>
      route.fulfill({
        status: 503,
        json: { ok: false },
      }),
    );
    await deleteFromLibrary();
    await expect(page.getByText(/Project kept/)).toBeVisible();
    await expect(card).toBeVisible();
    await page.unroute(revokePath);
  });

  await test.step("Revoke the server copy before completing local removal", async () => {
    await deleteFromLibrary();
    const response = await page.request.get(
      `/auth/capability-rooms/shares?projectId=${encodeURIComponent(projectId)}`,
    );
    expect(await response.json()).toEqual({ ok: true, shares: [] });
  });

  await test.step("Reject a new invitation from the stale tab", async () => {
    await staleTab.getByTestId("start-share").click();
    await expect(staleTab.getByTestId("share-error")).toContainText(/deleted/i);
    await expect(staleTab.getByTestId("share-link")).toHaveCount(0);
    await expect(staleTab.getByTestId("start-share")).toHaveCount(0);
  });
  await test.step("Close the stale tab and finish any pending cleanup", async () => {
    await staleTab.close();
    if (await card.count()) {
      await expect(page.getByTestId("library-notice")).toContainText(
        "Close other tabs",
      );
      await deleteFromLibrary();
    }
    await expect(card).toHaveCount(0);
  });
});
