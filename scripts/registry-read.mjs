import { parseCalver } from "./calver.mjs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// The engine can fail to pull for many reasons. Only a manifest lookup with
// an explicit missing-manifest result permits a brand new reference.
export async function inspectReference(ref, invoke = docker, pause = sleep) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      try {
        invoke(["manifest", "inspect", ref]);
      } catch (error) {
        const detail = String(error.stderr ?? "").trim();
        if (
          error.status === 1 &&
          !error.signal &&
          (detail === "no such manifest: " + ref ||
            /^manifest unknown(?:: [^\n]*)?$/i.test(detail))
        )
          return null;
        throw error;
      }
      invoke(["pull", ref]);
      const [image] = JSON.parse(invoke(["image", "inspect", ref]));
      const revision =
        image.Config.Labels?.["org.opencontainers.image.revision"];
      const version = image.Config.Labels?.["org.opencontainers.image.version"];
      const repo = ref.slice(0, ref.lastIndexOf(":"));
      const matches = image.RepoDigests.filter((value) =>
        value.startsWith(repo + "@sha256:"),
      );
      if (
        matches.length !== 1 ||
        !/@sha256:[a-f0-9]{64}$/.test(matches[0]) ||
        !/^[a-f0-9]{40}$/.test(revision) ||
        !parseCalver(version)
      )
        throw Error(
          "Image has ambiguous digest or missing release labels. Reconcile before publishing.",
        );
      return { revision, version, image: matches[0] };
    } catch (error) {
      if (attempt === 2) throw error;
      await pause(1000 * (attempt + 1));
    }
  }
}
function docker(args) {
  return execFileSync("docker", args, {
    timeout: 90000,
    encoding: "utf8",
    stdio: "pipe",
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await inspectReference(process.argv[2])));
