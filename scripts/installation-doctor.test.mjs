import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessInstallation,
  inspectInstallation,
} from "./installation-doctor.mjs";
const id = "a".repeat(64);
const services = {
  web: {
    protocol: 1,
    service: "web",
    ready: true,
    storageIdentity: id,
    features: { auth: true, hostedConnector: true, serverCopy: true },
  },
  sync: {
    protocol: 1,
    service: "sync",
    ready: true,
    storageIdentity: id,
    features: {
      authenticated: true,
      persistence: true,
      persistedRooms: "connector",
    },
  },
  connector: {
    protocol: 1,
    service: "connector",
    ready: true,
    storageIdentity: id,
    features: { auto: true },
  },
};
test("doctor distinguishes incomplete persistence, wrong shared volume and missing Auto state", () => {
  const required = { hostedConnector: true, serverCopy: true, auto: true };
  assert.equal(assessInstallation(services, required).ok, true);
  const bad = structuredClone(services);
  bad.sync.features.persistence = false;
  bad.connector.storageIdentity = "b".repeat(64);
  bad.connector.features.auto = false;
  assert.deepEqual(
    assessInstallation(bad, required)
      .checks.filter((c) => !c.ok)
      .map((c) => c.code),
    ["sync.persistence", "storage.shared_identity", "connector.auto"],
  );
  assert.equal(assessInstallation({ web: services.web }).ok, true); // static/local deployment
});
test("doctor probes explicit URLs, refuses redirects, reports outages without private fields", async () => {
  const calls = [];
  const result = await inspectInstallation(
    {
      services: {
        web: "https://example.test/prefix",
        sync: "https://example.test/sync",
      },
      require: { serverCopy: true },
    },
    "private-token",
    async (url, options) => {
      calls.push({ path: url.pathname, redirect: options.redirect });
      if (url.pathname.startsWith("/sync"))
        throw Error("private path and document");
      return Response.json(services.web);
    },
  );
  assert.deepEqual(calls, [
    { path: "/prefix/internal/installation", redirect: "error" },
    { path: "/sync/internal/installation", redirect: "error" },
  ]);
  assert.equal(result.ok, false);
  for (const field of ["private", "example.test", "prefix"])
    assert.equal(JSON.stringify(result).includes(field), false);
});
