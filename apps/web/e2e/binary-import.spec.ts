import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  createNamedLibraryProject,
  skipDemoSeed,
  suppressCoachOverlay,
} from "./app-helpers.js";
import { openFilesDock } from "./files-dock.js";

// ── Minimal stored-method zip builder (mirrors project-redesign.spec.ts) ───────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function buildStoredZip(entries: { name: string; data: Uint8Array }[]): Buffer {
  const te = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = te.encode(name);
    const crc = crc32(data);
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    chunks.push(lfh, data);
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    central.push(cdh);
    offset += lfh.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const c of [...chunks, ...central, eocd]) {
    out.set(c, at);
    at += c.length;
  }
  return Buffer.from(out);
}

// A real 1×1 PNG — typst's image() decodes it (a stub wouldn't resolve). Same
// bytes the compiler engine's #7 unit test uses.
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/**
 * #7 7D end-to-end: importing a project zip that contains an IMAGE must store the
 * bytes in the per-project BlobStore, add a content-addressed binary pointer to
 * the project, show the image as a binary row in the file tree (distinct from the
 * editable text rows — its label opens the preview, never the editor), and
 * resolve the bytes into the compile input so `image("…")` renders (the project
 * compiles to pages). This drives the WHOLE chain that had zero consumers before
 * this slice; a "tab reachable" assertion alone (wave-18 lesson) would not.
 */
test("a zip import with an image stores it, shows a binary row, and compiles", async ({
  page,
}) => {
  // Project import lives on the Projects page now (a zip is usually a project).
  await page.goto("/library");
  await expect(page.getByTestId("library")).toBeVisible({ timeout: 30_000 });

  // An Overleaf-style zip: a main.tex drawing the bundled image, + the PNG. A
  // `figure` float with `\includegraphics{logo.png}` converts to a Typst
  // `#figure(image("logo.png"))`, which resolves against /main.typ → /logo.png in
  // the VFS the binary channel feeds.
  const zip = buildStoredZip([
    {
      name: "chapters/a.tex",
      data: new TextEncoder().encode("Chapter fragment.\n"),
    },
    {
      name: "main.tex",
      data: new TextEncoder().encode(
        "\\documentclass{article}\n\\begin{document}\n" +
          "Imported with an image.\n\n" +
          "\\begin{figure}\n\\includegraphics{logo.png}\n\\caption{A figure}\n\\end{figure}\n" +
          "\\end{document}\n",
      ),
    },
    { name: "logo.png", data: PNG },
  ]);

  // Open "Import project", pick the archive, accept.
  await page.getByTestId("library-import-project").click();
  await expect(page.getByTestId("project-import-panel")).toBeVisible();
  await page.getByTestId("import-project-file").setInputFiles({
    name: "Illustrated.zip",
    mimeType: "application/zip",
    buffer: zip,
  });
  await expect(page.getByTestId("import-project-accept")).toBeEnabled({
    timeout: 30_000,
  });
  // The review does not warn about losing the image it is about to keep.
  await expect(page.getByTestId("import-project-dropped")).toHaveCount(0);
  await expect(page.getByTestId("import-project-assets")).toContainText("/logo.png");
  // Reload in place of mounting the editor. The library must have published
  // a complete durable project before navigation, including the image pointer.
  await page.evaluate(() => {
    const push = history.pushState.bind(history);
    history.pushState = (state, title, url) => {
      push(state, title, url);
      if (location.pathname.startsWith("/p/")) {
        location.reload();
        throw new DOMException("Test interrupted editor mount", "AbortError");
      }
    };
  });
  const reloaded = page.waitForEvent("load");
  await page.getByTestId("import-project-accept").click();
  await reloaded;
  // The new project opened.
  await expect(page).toHaveURL(/\/p\//, { timeout: 30_000 });
  await expect(page.getByTestId("project-name")).toHaveText("Illustrated", {
    timeout: 30_000,
  });
  await openFilesDock(page);

  // The detected main must survive import even when a chapter sorts before it.
  await expect(page.locator(".cm-content")).toContainText(
    "Imported with an image.",
  );

  // The image appears as a binary row at /logo.png (proves:
  // blobStore.put → createBinary → snapshot.binaryFiles → file tree).
  const binaryRow = page.locator(
    '[data-testid="project-binary-file"][data-path="/logo.png"]',
  );
  await expect(binaryRow).toBeVisible({ timeout: 30_000 });

  // The binary row never opens the editor: it is not the editable file button.
  await expect(
    page.locator('[data-testid="project-file"][data-path="/logo.png"]'),
  ).toHaveCount(0);

  // The project compiles to at least one page — the image() resolves because the
  // bytes were fetched from the BlobStore into the compile input. (A missing
  // binary channel would error on the unresolved image and never reach pages.)
  await expect(page.getByTestId("status")).toHaveText(/page\(s\)/, {
    timeout: 60_000,
  });
});

test("an archive can be dropped on the dialog, and picked again after an error", async ({
  page,
}) => {
  await page.goto("/library");
  await page.getByTestId("library-import-project").click();
  const zip = buildStoredZip([
    { name: "main.tex", data: new TextEncoder().encode("Text") },
  ]);
  const picker = page.getByTestId("import-project-file");
  const report = page.getByTestId("import-project-report");
  const pick = (buffer: Buffer) =>
    picker.setInputFiles({ name: "a.zip", mimeType: "application/zip", buffer });
  await pick(Buffer.from("broken"));
  await expect(page.getByTestId("import-project-error")).toContainText(
    "This file is not a ZIP archive, or its download is incomplete.",
  );
  // An empty value is what lets the same file count as a new choice.
  await expect(picker).toHaveValue("");
  await pick(zip);
  await expect(report).toBeVisible();
  await expect(page.getByTestId("import-project-accept")).toHaveText(
    "Create project with 1 file",
  );
  await page.getByTestId("import-project-clear").click();
  await expect(report).toHaveCount(0);

  const url = page.url();
  const dataTransfer = await page.evaluateHandle((data) => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "a.zip"),
    );
    return transfer;
  }, zip.toString("base64"));
  const panel = page.locator(".authoring-panel");
  await panel.dispatchEvent("dragover", { dataTransfer });
  await expect(panel).toHaveAttribute("data-dropping", "true");
  await panel.dispatchEvent("drop", { dataTransfer });
  await expect(panel).not.toHaveAttribute("data-dropping");
  await expect(report).toBeVisible();
  expect(page.url()).toBe(url);

  // A project that cannot be registered leaves no database that nobody can delete.
  await page.evaluate(() => {
    const transact = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const [stores, mode] = args;
      if (mode === "readwrite" && Array.isArray(stores) && stores.includes("projects") && stores.includes("members")) {
        IDBDatabase.prototype.transaction = transact;
        throw new DOMException("Registration unavailable", "QuotaExceededError");
      }
      return transact.apply(this, args);
    };
  });
  const projectDatabases = () => page.evaluate(async () =>
    (await indexedDB.databases()).map((db) => db.name).filter((name) => /^galley(\.blobs\.|-local-project-)/.test(name!)));
  expect(await projectDatabases()).toEqual([]);
  await page.getByTestId("import-project-accept").click();
  await expect(page.getByTestId("import-project-error")).toBeVisible();
  await expect.poll(projectDatabases).toEqual([]);
  expect(page.url()).toBe(url);
});

test("a backup of two projects can be read back one project at a time", async ({
  page,
}) => {
  await skipDemoSeed(page);
  await suppressCoachOverlay(page);
  await page.goto("/library");
  for (const name of ["Optics", "Heat"]) await createNamedLibraryProject(page, name);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  for (const name of ["Optics", "Heat"])
    await page.getByLabel(`Select ${name}`, { exact: true }).check();
  const download = page.waitForEvent("download");
  await page.getByRole("group", { name: "Organize selected projects" }).getByRole("button", { name: "Export", exact: true }).click();
  const backup = await download;
  expect(backup.suggestedFilename()).toBe("accapo-projects.tar");

  await page.getByTestId("library-import-project").click();
  await page.getByTestId("import-project-file").setInputFiles(await backup.path().then(async (path) => ({
    name: "accapo-projects.tar",
    mimeType: "application/x-tar",
    buffer: await readFile(path),
  })));
  const choices = page.getByRole("group", { name: "Projects in this backup" });
  await expect(choices).toContainText("This backup holds 2 projects.");
  await choices.getByRole("button", { name: "Optics" }).click();
  await expect(page.getByTestId("import-project-report")).toContainText("/main.typ");
  await page.getByTestId("import-project-accept").click();
  await expect(page.getByTestId("project-name")).toHaveText("Optics", { timeout: 30_000 });
});

test("a file with Windows line endings is edited where the writer types", async ({ page }) => {
  await suppressCoachOverlay(page);
  await page.goto("/library");
  await page.getByTestId("library-import-project").click();
  await page.getByTestId("import-project-file").setInputFiles({
    name: "Windows.zip",
    mimeType: "application/zip",
    buffer: buildStoredZip([
      { name: "main.typ", data: new TextEncoder().encode("= One\r\n\r\nTwo\r\n\r\nLast line") },
    ]),
  });
  await page.getByTestId("import-project-accept").click();
  await expect(page).toHaveURL(/\/p\//, { timeout: 30_000 });
  const editor = page.locator('[data-testid="editor"] .cm-content');
  await expect(editor).toContainText("Last line");
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("!");
  await expect(editor).toContainText("Last line!");
  await expect(page.getByTestId("save-state")).toHaveAttribute("data-state", "saved", { timeout: 30_000 });
  // The editor shows what it typed. A reload shows what was stored.
  await page.reload();
  await expect(editor).toContainText("Last line", { timeout: 60_000 });
  await expect(page.locator(".cm-line").last()).toHaveText("Last line!");
});
