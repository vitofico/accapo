import { test, expect, type Page } from "@playwright/test";
import { gotoEditor, openAgentPanel } from "./app-helpers.js";
import { openProposalReview } from "./proposal-helpers.js";

async function replaceSource(page: Page, source: string) {
  // CodeMirror owns its selection. Firefox can prepend locator.fill() to
  // the existing document, changing the line numbers and page mapping.
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(source);
  await expect(editor.locator(".cm-line")).toHaveText(source.split("\n"));
}

async function propose(page: Page) {
  await gotoEditor(page);
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();
  await expect(page.getByTestId("proposal-review-open")).toBeVisible({
    timeout: 90_000,
  });
}

test("pending proposal stays reachable outside Agent; review renders Current and Proposed and can close/reopen", async ({
  page,
}) => {
  await propose(page);
  await expect(page.getByTestId("diff-review")).toHaveCount(0);
  await page.getByTestId("collapse-sidebar").click();
  const entry = page.getByTestId("proposal-review-open");
  await expect(entry).toBeVisible();
  await expect(
    page.locator('.sidebar [data-testid="proposal-review-open"]'),
  ).toHaveCount(0);
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await expect(editor).not.toContainText("Inserted by the Accapo demo agent.");

  await openProposalReview(page);
  const review = page.getByTestId("proposal-review-workspace");
  await expect(review.getByTestId("diff-review")).toContainText("Demo Section");
  await expect(review.getByTestId("proposal-review-proposed")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    review.locator('[data-testid="proposal-review-preview"] svg').first(),
  ).toBeVisible({ timeout: 60_000 });
  const proposed = await review
    .getByTestId("proposal-review-preview")
    .locator("svg")
    .first()
    .innerHTML();
  await review.getByTestId("proposal-review-current").click();
  await expect(review.getByTestId("proposal-review-current")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    review.locator('[data-testid="proposal-review-preview"] svg').first(),
  ).toBeVisible();
  const current = await review
    .getByTestId("proposal-review-preview")
    .locator("svg")
    .first()
    .innerHTML();
  expect(current).not.toBe(proposed);

  // The live panes and the review owner survive a responsive breakpoint change.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(review).toBeVisible();
  await expect(review.getByTestId("proposal-review-current")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(review).toBeVisible();
  await expect(review.getByTestId("proposal-review-current")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await review.getByTestId("proposal-review-close").click();
  await expect(review).toHaveCount(0);
  await expect(entry).toBeFocused();
  await expect(editor).not.toContainText("Inserted by the Accapo demo agent.");
  await openAgentPanel(page);
  await page.getByTestId("contents-toggle").click();
  const contents = page.getByTestId("contents-drawer");
  await expect(contents).toBeVisible();
  await openProposalReview(page);
  await expect(contents).toBeHidden();
  await expect(page.getByTestId("accept")).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId("reject").click();
  await expect(contents).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(entry).toHaveCount(0);
  await expect(editor).not.toContainText("Inserted by the Accapo demo agent.");
});

test("phone tab switching keeps a pending proposal available for dedicated review", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await propose(page);
  const tab = (name: string) =>
    page.locator(`[data-testid="tab"][data-tab="${name}"]`);
  const entry = page.getByTestId("proposal-review-open");
  for (const name of ["editor", "preview", "agent"]) {
    await tab(name).click();
    await expect(entry).toBeVisible();
    await expect(page.getByTestId("diff-review")).toHaveCount(0);
  }
  await openProposalReview(page);
  const review = page.getByTestId("proposal-review-workspace");
  await expect(review.getByTestId("diff-review")).toContainText("Demo Section");
  await expect(review.getByTestId("proposal-review-current")).toBeVisible();
  await expect(review.getByTestId("proposal-review-proposed")).toBeVisible();
  await expect(page.getByTestId("accept")).toBeEnabled({ timeout: 60_000 });
  await expect(review.getByTestId("proposal-review-preview")).toBeVisible();
  await expect(review.locator(".proposal-excerpt")).toContainText("Demo Section");
  await review.getByTestId("proposal-review-source").click();
  await expect(
    review.getByRole("complementary", {
      name: "Proposal source and diagnostics",
    }),
  ).toBeVisible();
  await expect(
    review
      .locator(".diff-add")
      .filter({ hasText: "Inserted by the Accapo demo agent." }),
  ).toBeVisible();
  await review.getByTestId("proposal-review-source").click();
  await expect(review.getByTestId("proposal-review-preview")).toBeVisible();
  const box = await review.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeLessThanOrEqual(390);

  await page.getByTestId("refine-proposal").click();
  await expect(page.getByTestId("refine-input")).toBeFocused();
  // Emulate a keyboard overlay that shrinks the visual viewport only.
  const visibleBottom = await page.evaluate(() => {
    const viewport = window.visualViewport!;
    const height = viewport.height - 280;
    Object.defineProperty(viewport, "height", {
      value: height,
      configurable: true,
    });
    viewport.dispatchEvent(new Event("resize"));
    return height + viewport.offsetTop;
  });
  const submit = page.getByTestId("refine-submit");
  await expect
    .poll(async () => {
      const bounds = await submit.boundingBox();
      return bounds ? bounds.y + bounds.height : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(visibleBottom);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("refine-input")).toHaveCount(0);
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Reflect.deleteProperty(viewport, "height");
    viewport.dispatchEvent(new Event("resize"));
  });
  await review.getByTestId("proposal-review-close").click();
  await expect(entry).toBeVisible();
  await tab("editor").click();
  await openProposalReview(page);
  await page.getByTestId("accept").click();
  await expect(review).toHaveCount(0);
  await tab("editor").click();
  await expect(
    page.locator('[data-testid="editor"] .cm-content'),
  ).toContainText("Inserted by the Accapo demo agent.");
  await expect(entry).toHaveCount(0);
});

test("review opens the appended page and highlights its changed passage in the viewport", async ({
  page,
}) => {
  await gotoEditor(page, { id: "review-appended-page" });
  await replaceSource(
    page,
    "= Cover\n#pagebreak()\n= Chapter\nThe first chapter ends here.\n#pagebreak(weak: true)",
  );
  await expect(page.getByTestId("status")).toHaveText("2 page(s)", {
    timeout: 60_000,
  });
  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();
  await openProposalReview(page);
  const review = page.getByTestId("proposal-review-workspace");
  await expect(
    review.getByText("Change on page 3", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(review.getByTestId("preview-source-highlight")).toBeInViewport();
  await review.getByTestId("proposal-review-current").click();
  await expect(
    review.getByText("Adjacent passage on page 2", { exact: true }),
  ).toBeVisible();
  await expect(review.getByTestId("preview-source-highlight")).toBeInViewport();
});

test("an unmapped proposal leads with the exact source diff on a phone", async ({
  page,
}) => {
  await gotoEditor(page, { id: "review-fixed-cover" });
  await replaceSource(page, "#show: body => [Fixed cover.]\nThe source body.");
  await expect(page.getByTestId("status")).toHaveText("1 page(s)", {
    timeout: 60_000,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("tab-bar")).toBeVisible();
  await openAgentPanel(page);
  await page.getByTestId("agent-send").click();
  await openProposalReview(page);
  const review = page.getByTestId("proposal-review-workspace");
  await expect(review.getByTestId("accept")).toBeEnabled({ timeout: 60_000 });
  await expect(review.getByRole("complementary")).toBeVisible();
  await expect(review.locator(".proposal-review-file")).toHaveText(
    "/main.typ · line 3",
  );
  await expect(
    review.locator(".diff-add").filter({ hasText: "Demo Section" }),
  ).toBeVisible();
  await expect(review.getByTestId("proposal-review-preview")).toBeHidden();
  await review.getByTestId("proposal-review-source").click();
  await expect(review.getByTestId("proposal-review-preview")).toBeVisible();
});

test("a short window still says what the compile check found, beside the buttons", async ({
  page,
}) => {
  await propose(page);
  await page.setViewportSize({ width: 800, height: 400 });
  await openProposalReview(page);
  const review = page.getByTestId("proposal-review-workspace");
  await expect(review.getByTestId("accept")).toBeEnabled({ timeout: 60_000 });
  const verdict = review.locator(".diff-head > span").first();
  await expect(verdict).not.toBeEmpty();
  await expect(verdict).toBeInViewport({ ratio: 1 });
  await expect(review.getByTestId("accept")).toBeInViewport({ ratio: 1 });
  const row = await verdict.boundingBox();
  const accept = await review.getByTestId("accept").boundingBox();
  expect(row!.x + row!.width).toBeLessThanOrEqual(accept!.x);
  expect(row!.height).toBeLessThanOrEqual(36);
});
