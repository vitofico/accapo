import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const filename = "runtime.cdx.json";

function assertRuntime(document, image) {
  if (
    !/^.+@sha256:[a-f0-9]{64}$/.test(image) ||
    document?.bomFormat !== "CycloneDX" ||
    !document.metadata ||
    !Array.isArray(document.components) ||
    !document.components.length
  )
    throw Error("Missing runtime inventory or image digest");
}

// Keep compiled browser assets distinct from packages discovered by Syft.
// Read the candidate's actual dist, including fingerprinted bundles.
export function attachBrowserFiles(document, image, dist) {
  assertRuntime(document, image);
  const files = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name))
    .sort();
  if (
    !files.includes(join(dist, "index.html")) ||
    !files.some((path) => path.endsWith(".wasm"))
  )
    throw Error("Incomplete runtime web bundle");
  document.metadata.properties ??= [];
  document.metadata.properties.push({ name: "accapo.runtime", value: image });
  for (const path of files) {
    const name = "apps/web/dist/" + path.slice(dist.length + 1);
    document.components.push({
      type: "file",
      name,
      hashes: [{ alg: "SHA-256", content: hash(readFileSync(path)) }],
    });
  }
  return document;
}

export function verifyRuntime(bytes, manifest) {
  const document = JSON.parse(bytes.toString("utf8"));
  const { image, inventory } = manifest;
  assertRuntime(document, image);
  const bindings = document.metadata.properties?.filter(
    (row) => row.name === "accapo.runtime",
  );
  if (
    bindings?.length !== 1 ||
    bindings[0].value !== image ||
    inventory?.file !== filename ||
    inventory.sha256 !== hash(bytes)
  )
    throw Error("Runtime image or inventory checksum mismatch");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [command, arg, dist] = process.argv.slice(2);
  const bytes = readFileSync(filename);
  if (command === "attach") {
    const result = attachBrowserFiles(
      JSON.parse(bytes.toString("utf8")),
      arg,
      dist,
    );
    writeFileSync(filename, JSON.stringify(result) + "\n");
  } else if (command === "verify") {
    verifyRuntime(bytes, JSON.parse(readFileSync(arg, "utf8")));
    console.log("Runtime image and inventory checksum match.");
  } else
    throw Error(
      "Expected attach <image> <dist> or verify <release-manifest.json>",
    );
}
