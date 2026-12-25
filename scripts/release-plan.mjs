#!/usr/bin/env node
import { parseCalver } from "./calver.mjs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
/** Reuse durable commit-labelled image state or a tag on this commit after partial publication. */
export function selectReleaseVersion({
  headTags,
  candidateVersion,
  nextVersion,
  otherCommitTags = [],
}) {
  const versions = headTags.filter((tag) => parseCalver(tag));
  if (versions.length > 1)
    throw Error("Multiple release versions point to this commit");
  if (candidateVersion && !parseCalver(candidateVersion))
    throw Error("Candidate version label is invalid");
  if (versions[0] && candidateVersion && versions[0] !== candidateVersion)
    throw Error("Candidate and source tag disagree");
  if (candidateVersion && otherCommitTags.includes(candidateVersion))
    throw Error("Candidate version belongs to a different commit");
  const version = versions[0] || candidateVersion || nextVersion;
  if (!parseCalver(version)) throw Error("Invalid release version");
  return version;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const git = (args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const headTags = git(["tag", "--points-at", "HEAD"]).split("\n");
  const nextVersion = execFileSync(process.execPath, ["scripts/calver.mjs"], {
    encoding: "utf8",
  }).trim();
  const otherCommitTags = git(["tag", "--list"])
    .split("\n")
    .filter((tag) => !headTags.includes(tag));
  process.stdout.write(
    selectReleaseVersion({
      headTags,
      candidateVersion: process.argv[2] || undefined,
      nextVersion,
      otherCommitTags,
    }) + "\n",
  );
}
