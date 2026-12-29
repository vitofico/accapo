#!/usr/bin/env node
/** Operator-configured URLs only. Output is fixed check codes, never URLs or credentials. */
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function assessInstallation(services, required = {}) {
  const checks = [];
  const add = (code, ok) => checks.push({ code, ok: Boolean(ok) });
  for (const [service, value] of Object.entries(services)) {
    add(
      `${service}.protocol`,
      value?.protocol === 1 && value.service === service,
    );
    add(`${service}.ready`, value?.ready === true);
  }
  const web = services.web,
    sync = services.sync,
    connector = services.connector;
  add("web.present", web);
  if (required.serverCopy || required.hostedConnector) {
    add("web.auth", web?.features?.auth);
    add("sync.authenticated", sync?.features?.authenticated);
    add(
      "sync.persistence",
      sync?.features?.persistence &&
        ["all", "connector"].includes(sync?.features?.persistedRooms),
    );
    const identities = [
      web?.storageIdentity,
      sync?.storageIdentity,
      ...(required.hostedConnector ? [connector?.storageIdentity] : []),
    ];
    add(
      "storage.shared_identity",
      identities.every(
        (id) =>
          typeof id === "string" &&
          /^[a-f0-9]{64}$/.test(id) &&
          id === identities[0],
      ),
    );
  }
  if (required.serverCopy) add("web.server_copy", web?.features?.serverCopy);
  if (required.hostedConnector) {
    add("web.hosted_connector", web?.features?.hostedConnector);
    add("connector.present", connector);
  }
  if (required.auto) add("connector.auto", connector?.features?.auto);
  return { ok: checks.every((check) => check.ok), checks };
}
export async function inspectInstallation(config, token, fetcher = fetch) {
  if (!token?.trim()) throw Error("GALLEY_METRICS_TOKEN is required");
  const required = config.require ?? {};
  if (
    typeof required !== "object" ||
    Object.entries(required).some(
      ([name, value]) =>
        !["serverCopy", "hostedConnector", "auto"].includes(name) ||
        typeof value !== "boolean",
    )
  )
    throw Error(
      "Unknown requirement: use serverCopy, hostedConnector or auto, each true or false",
    );
  const services = {},
    probes = [];
  for (const [service, raw] of Object.entries(config.services ?? {})) {
    if (!["web", "sync", "connector"].includes(service))
      throw Error("Unknown service role");
    const url = new URL(raw);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error(
        "Service URLs must be HTTP(S), without credentials, query or fragment",
      );
    // Preserve operator-supplied ingress prefixes, e.g. /sync/internal/installation.
    url.pathname = url.pathname.replace(/\/$/, "") + "/internal/installation";
    let reachable = false;
    services[service] = null;
    try {
      const response = await fetcher(url, {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(3_000),
      });
      reachable = true;
      if (response.ok) services[service] = await response.json();
    } catch {
      // The checks below say which step failed, never the error: it can hold the URL.
    }
    probes.push({ code: `${service}.reachable`, ok: reachable });
    if (reachable)
      probes.push({
        code: `${service}.endpoint`,
        ok: services[service] !== null,
      });
  }
  const { ok, checks } = assessInstallation(services, required);
  return {
    ok: ok && probes.every((probe) => probe.ok),
    checks: [...probes, ...checks],
  };
}
export async function initializeIdentity(directory) {
  await writeFile(
    join(directory, ".galley-installation-id"),
    randomBytes(32).toString("hex") + "\n",
    { mode: 0o600, flag: "wx" },
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const [mode, file] = process.argv.slice(2);
    if (mode === "init-data" && file) {
      await initializeIdentity(file);
      process.stdout.write('{"ok":true}\n');
    } else if (mode === "check" && file) {
      const result = await inspectInstallation(
        JSON.parse(await readFile(file, "utf8")),
        process.env.GALLEY_METRICS_TOKEN,
      );
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      if (!result.ok) process.exitCode = 1;
    } else
      throw Error(
        "Usage: installation-doctor.mjs init-data <shared-data-dir> | check <config.json>",
      );
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
