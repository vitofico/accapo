import { test, expect } from "@playwright/test";

test("profile photo follows the account in this browser and can be replaced or removed", async ({
  page,
}) => {
  let userId = "oidc:ada";
  await page.addInitScript(() =>
    Object.assign(window, { __GALLEY_CONFIG__: { auth: true } }),
  );
  await page.route("**/auth/me", (route) =>
    route.fulfill({ json: { authenticated: true, userId, display: "Ada" } }),
  );
  await page.goto("/settings#identity");
  await expect(page).toHaveTitle("Accapo");
  const chip = page.getByTestId("account-chip");
  const image = chip.locator("img");
  const picker = page.getByLabel("Choose profile photo");
  const upload = async (color: string) => {
    const data = await page.evaluate((color) => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 300, 150);
      return canvas.toDataURL().split(",")[1]!;
    }, color);
    const file = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: /^(Add|Change) photo$/ }).click();
    await (
      await file
    ).setFiles({
      name: "photo.png",
      mimeType: "image/png",
      buffer: Buffer.from(data, "base64"),
    });
  };
  await expect(chip).toBeVisible();
  await upload("blue");
  await expect(image).toHaveJSProperty("naturalWidth", 160);
  const original = await image.getAttribute("src");
  expect(original).toMatch(/^data:image\/jpeg;base64,/);
  await picker.setInputFiles({
    name: "bad.png",
    mimeType: "image/png",
    buffer: Buffer.from("<svg/>"),
  });
  await expect(
    page.getByRole("group", { name: "Profile photo" }).getByRole("alert"),
  ).toContainText("JPEG");
  await expect(image).toHaveAttribute("src", original!);
  await upload("red");
  await expect(image).not.toHaveAttribute("src", original!);
  await page.reload();
  await expect(image).toHaveJSProperty("naturalHeight", 160);
  userId = "oidc:b";
  await page.reload();
  await expect(chip).toBeVisible();
  await expect(image).toHaveCount(0);
  userId = "oidc:ada";
  await page.reload();
  await page.getByRole("button", { name: "Remove photo" }).click();
  await expect(image).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Add photo" })).toBeVisible();
  await expect(image).toHaveCount(0);
});
