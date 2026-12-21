import { test, expect } from "@playwright/test";
import { gotoEditor, suppressCoachOverlay } from "./app-helpers.js";

test.use({ colorScheme: "light" });

test("fresh installs offer Studio, Golden Ochre, Plum Press and Aegean, with Studio active", async ({ page }) => {
  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.goto("/settings#appearance");
  const choices = page.getByRole("group", { name: "Colour palette" });
  await expect(choices.getByRole("button")).toHaveCount(4);
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-golden-ochre")).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByTestId("settings-skin-press")).toContainText("Plum Press");
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

test("Aegean keeps blue controls and terracotta labels across a mode change and reload", async ({ page }) => {
  await page.goto("/settings#appearance");
  const choice = page.getByTestId("settings-skin-aegean");
  const heading = page.getByRole("heading", { name: "Colour palette" });
  await choice.click();
  await expect(heading).toHaveCSS("color", "rgb(164, 63, 51)");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(250, 247, 239)");
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await expect(heading).toHaveCSS("color", "rgb(242, 163, 142)");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(19, 45, 66)");
  await expect.poll(() => page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
  )).toBe("#9ac7e8");
});

test("Studio and mode selections persist across the settings, library and editor", async ({ page }) => {
  await page.goto("/settings#appearance");
  await page.getByTestId("settings-skin-studio").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");

  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(16, 17, 19)");
  await gotoEditor(page);
  await expect(page.getByTestId("editor")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-skin", "studio");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  await page.goto("/settings#appearance");
  await page.getByTestId("settings-skin-golden-ochre").click();
  await page.reload();
  await expect(page.getByTestId("settings-skin-golden-ochre")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(41, 38, 33)");
  await expect.poll(() => page.evaluate(() => localStorage.getItem("galley.skin"))).toBe("golden-ochre");
});

test("saved Press opens Plum Press in the stored mode", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("galley.skin", "press");
    localStorage.setItem("galley.theme", "light");
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings#appearance");
  await page.reload();
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-theme-light")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("data-skin", "press");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(243, 237, 248)");

  await page.goto("/library");
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(243, 237, 248)");
});

test("Plum Press persists in dark mode alongside a separate background", async ({ page }) => {
  await page.goto("/settings#appearance");
  await page.getByTestId("settings-skin-press").click();
  await page.getByTestId("settings-background-plain").click();
  await page.getByTestId("settings-theme-dark").click();
  await page.reload();
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-background-plain")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(36, 26, 45)");
  expect(await page.evaluate(() => localStorage.getItem("galley.skin"))).toBe("press");
});

test("keyboard focus and the active check mark identify different options", async ({ page }) => {
  await page.goto("/settings#appearance");
  for (const [activeId, nextId] of [
    ["settings-background-paper-layers", "settings-background-plain"],
    ["settings-skin-studio", "settings-skin-golden-ochre"],
    ["settings-theme-light", "settings-theme-dark"],
  ] as const) {
    const active = page.getByTestId(activeId);
    const next = page.getByTestId(nextId);
    await active.focus();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    await expect(next).toHaveCSS("outline-style", "solid");
    await expect(next).toHaveCSS("outline-offset", "3px");
    await expect(next).toHaveAttribute("aria-pressed", "false");
    await expect(active).toHaveAttribute("aria-pressed", "true");
    expect(await active.evaluate((el) => getComputedStyle(el, "::after").borderRightWidth))
      .toBe("2px");
    expect(await next.evaluate((el) => getComputedStyle(el, "::after").content)).toBe("none");
    await page.keyboard.press("Space");
    await expect(next).toHaveAttribute("aria-pressed", "true");
    await expect(active).toHaveAttribute("aria-pressed", "false");
  }
});

test("applied settings survive route changes when storage reads work and writes are denied", async ({ page }) => {
  await suppressCoachOverlay(page);
  await page.addInitScript(() => {
    const saved = new Map([
      ["galley.backgroundStyle", "artwork"],
      ["galley.skin", "studio"],
      ["galley.theme", "light"],
    ]);
    for (const [key, value] of saved) localStorage.setItem(key, value);
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && saved.has(key)) {
        throw new DOMException("Appearance storage is read-only", "QuotaExceededError");
      }
      write.call(this, key, value);
    };
  });

  await page.goto("/settings#appearance");
  await page.getByTestId("settings-background-plain").click();
  await page.getByTestId("settings-skin-press").click();
  await page.getByTestId("settings-theme-dark").click();
  expect(await page.evaluate(() => [
    localStorage.getItem("galley.backgroundStyle"),
    localStorage.getItem("galley.skin"),
    localStorage.getItem("galley.theme"),
  ])).toEqual(["artwork", "studio", "light"]);

  await page.getByTestId("settings-back").click();
  await expect(page.getByTestId("library")).toHaveCSS("background-color", "rgb(36, 26, 45)");
  await page.getByTestId("library-new-project").click();
  await expect(page.getByTestId("editor")).toBeVisible();
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-skin", "press");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveAttribute("data-background-style", "plain");

  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings-background-plain")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-press")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-theme-dark")).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(page.getByTestId("settings-background-paper-layers")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-skin-studio")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("settings-theme-light")).toHaveAttribute("aria-pressed", "true");
});
