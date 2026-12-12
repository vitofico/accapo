// --- Font family aliasing -------------------------------------------------
// The typst-assets New Computer Modern faces register their family (name ID 1)
// as the spaceless "NewComputerModern10". Every Typst author — and all of
// Galley's bundled templates/demos — write `#set text(font: "New Computer
// Modern")`, the canonical name. Unaliased, that string resolves to nothing:
// the browser worker silently falls back to another face (wrong typography +
// an "unknown font family" warning) and the font-less server-compile path
// fails outright. Rename the family in-place so the canonical name just works
// on BOTH compile paths, with zero per-document churn.
//
// The rewrite swaps only `name` table records whose nameID === 1 and whose
// value is the source family, with a target of the SAME byte length — so every
// record/string offset is untouched (no table relocation, no directory
// rebuild). Table checksums are not recomputed: ttf-parser (what Typst uses)
// ignores them. Idempotent: already-aliased files have no matching record.
const NAME_TABLE_ID = 0x6e616d65; // 'name'
const FAMILY_NAME_ID = 1;

// Decode/encode a `name` record string. Mac (platform 1) strings are 1-byte
// Mac-Roman; everything else (Windows 3 / Unicode 0) is 2-byte UTF-16BE. We read
// big-endian explicitly (no `subarray().swap16()`, which would mutate the source
// buffer in place) and encode the same way, so the two are exact inverses.
function decodeName(buf, off, length, platformId) {
  if (platformId === 1) return buf.toString("latin1", off, off + length);
  let s = "";
  for (let i = 0; i + 1 < length; i += 2)
    s += String.fromCharCode(buf.readUInt16BE(off + i));
  return s;
}
function encodeName(str, platformId) {
  if (platformId === 1) return Buffer.from(str, "latin1");
  const b = Buffer.alloc(str.length * 2);
  for (let i = 0; i < str.length; i++)
    b.writeUInt16BE(str.charCodeAt(i), i * 2);
  return b;
}

/**
 * Rewrite every `name`-table family record equal to `from` into `to`, in place.
 * `from`/`to` MUST be equal-length ASCII (they encode to equal byte counts in
 * both the Mac-Roman 1-byte and the Windows/Unicode UTF-16BE 2-byte schemes), so
 * record/string offsets never move. Returns the number of records rewritten.
 */
function aliasFamilyInPlace(buf, from, to) {
  if (from.length !== to.length)
    throw new Error(`alias must preserve length: "${from}" → "${to}"`);
  const numTables = buf.readUInt16BE(4);
  let nameOff = -1;
  let nameLen = 0;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.readUInt32BE(rec) === NAME_TABLE_ID) {
      nameOff = buf.readUInt32BE(rec + 8);
      nameLen = buf.readUInt32BE(rec + 12);
      break;
    }
  }
  if (nameOff < 0) return 0;
  const count = buf.readUInt16BE(nameOff + 2);
  const storageOff = nameOff + buf.readUInt16BE(nameOff + 4);
  let rewritten = 0;
  for (let i = 0; i < count; i++) {
    const r = nameOff + 6 + i * 12;
    if (buf.readUInt16BE(r + 6) !== FAMILY_NAME_ID) continue;
    const platformId = buf.readUInt16BE(r);
    const length = buf.readUInt16BE(r + 8);
    const off = storageOff + buf.readUInt16BE(r + 10);
    if (off + length > nameOff + nameLen) continue; // defensive: out-of-table record
    if (decodeName(buf, off, length, platformId) !== from) continue;
    const next = encodeName(to, platformId);
    if (next.length !== length) continue; // length guard (defensive)
    next.copy(buf, off);
    rewritten++;
  }
  return rewritten;
}

import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { download } from "./download.mjs";

const root = dirname(
  fileURLToPath(new URL("../package.json", import.meta.url)),
);
export const inventory = JSON.parse(
  readFileSync(join(root, "scripts/font-inventory.json"), "utf8"),
);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const escape = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function replace(path, bytes) {
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, bytes);
  renameSync(temp, path);
}

export function noticesHtml(env, faces = inventory) {
  const revision = /^[a-f0-9]{40}$/.test(env.ACCAPO_REVISION || "")
    ? env.ACCAPO_REVISION
    : null;
  let source = "";
  if (env.ACCAPO_SOURCE_URL) {
    const url = new URL(env.ACCAPO_SOURCE_URL);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error(
        "Set ACCAPO_SOURCE_URL to a public source URL without credentials",
      );
    source =
      '<a href="' +
      escape(
        url.href.replace(/\/$/, "") + (revision ? "/tree/" + revision : ""),
      ) +
      '">Open source repository</a>';
  }
  const texts = new Map([
    ["LICENSE", join(root, "../../LICENSE")],
    ["NOTICE", join(root, "../../NOTICE")],
    ["Inter-OFL.txt", join(root, "src/demo/journal-layouts/Inter-OFL.txt")],
  ]);
  for (const name of readdirSync(join(root, "notices")).sort()) {
    if (name.endsWith(".txt")) texts.set(name, join(root, "notices", name));
  }
  const notices = Array.from(texts, ([name, path]) => {
    const text = readFileSync(path, "utf8").trim();
    if (!text) throw Error("Empty attribution " + name);
    return (
      '<details id="' +
      escape(name) +
      '"><summary>' +
      escape(name) +
      "</summary><pre>" +
      escape(text) +
      "</pre></details>"
    );
  }).join("\n");
  const rows = faces
    .map((face) => {
      if (!texts.has(face.notice))
        throw Error("Missing attribution for " + face.file);
      return (
        "<li>" +
        escape(face.file) +
        " · " +
        escape(face.version) +
        " · " +
        escape(face.notice) +
        (face.attribution ? "<br>" + escape(face.attribution) : "") +
        (face.alias ? "<br>" + escape(face.alias) : "") +
        "</li>"
      );
    })
    .join("\n");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accapo · Source and licenses</title>
<style>body{font:1rem/1.5 system-ui;max-width:65ch;margin:auto;padding:1.5rem;overflow-wrap:anywhere}pre{white-space:pre-wrap}summary{cursor:pointer;padding:.65rem 0}li{margin-block:.6rem}</style>
<main><a href="./settings">Back to Settings</a><h1>Source and licenses</h1>
<p>Accapo · GNU AGPL version 3 only</p><p>Revision <code>${revision || "unknown (local build)"}</code> ${source}</p>
<p>Typst compiler and renderer via typst.ts 0.7.0. Typst upstream notice at revision 951788c.</p>
<h2>Bundled fonts</h2><a href="./font-inventory.json">Full inventory with source URLs and SHA-256 checksums</a><ul>${rows}</ul>
<h2>Notices and license texts</h2>${notices}</main></html>\n`;
}

export async function stageAssets(
  publicDir,
  fetchFile = download,
  faces = inventory,
  env = process.env,
) {
  const fonts = join(publicDir, "fonts");
  const stampPath = join(publicDir, "../.font-cache.json");
  const names = new Set(faces.map((face) => face.file));
  if (names.size !== faces.length || names.size !== 19)
    throw Error("Incomplete or duplicate font inventory");
  const html = noticesHtml(env, faces);
  mkdirSync(fonts, { recursive: true });
  for (const file of readdirSync(fonts)) {
    if (/\.(ttf|otf|woff2?|ttc)$/i.test(file) && !names.has(file))
      throw Error("Unlisted distributable font in public/fonts: " + file);
  }
  let prior = {};
  if (existsSync(stampPath)) {
    try {
      prior = JSON.parse(readFileSync(stampPath, "utf8"));
    } catch {
      prior = {};
    }
  }
  const stamps = {},
    changes = [];
  for (const face of faces) {
    const path = join(fonts, face.file);
    const stamp = sha(JSON.stringify(face));
    stamps[face.file] = {
      stamp,
      source: face.source,
      version: face.version,
      bytes: face.bytes,
      alias: face.alias ?? null,
    };
    // A verified, previously unstamped cache is usable without network access.
    if (
      existsSync(path) &&
      (!prior?.[face.file] || prior[face.file].stamp === stamp)
    ) {
      const current = readFileSync(path);
      if (current.length === face.bytes && sha(current) === face.sha256)
        continue;
    }
    changes.push(face);
  }
  if (changes.length)
    console.log("Downloading " + changes.length + " pinned compiler fonts…");
  const updates = await Promise.all(
    changes.map(async (face) => {
      const bytes = Buffer.from(await fetchFile(face.source));
      if (sha(bytes) !== face.sourceSha256)
        throw Error("Original font checksum mismatch for " + face.file);
      if (
        face.alias &&
        !aliasFamilyInPlace(bytes, "NewComputerModern10", "New Computer Modern")
      )
        throw Error("Missing expected family alias in " + face.file);
      if (bytes.length !== face.bytes || sha(bytes) !== face.sha256)
        throw Error("Distributed font checksum mismatch for " + face.file);
      return { path: join(fonts, face.file), bytes };
    }),
  );
  for (const { path, bytes } of updates) replace(path, bytes);
  replace(
    join(publicDir, "font-inventory.json"),
    JSON.stringify(faces, null, 2) + "\n",
  );
  replace(join(publicDir, "notices.html"), html);
  replace(stampPath, JSON.stringify(stamps, null, 2) + "\n");
}
