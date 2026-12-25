#!/usr/bin/env node
// CalVer tags use YYYY.MM.DD.N, starting at 1 each UTC day.
//
// Usage:
//   node scripts/calver.mjs            print the next version (no git changes)
//   node scripts/calver.mjs --current  print the latest existing CalVer tag
//   node scripts/calver.mjs --tag      create the git tag for the next version
//   node scripts/calver.mjs --tag --push  also push the tag to origin
//
// Pure Node + git; no dependencies. Ported from the Python service template so
// the release workflow doesn't need a Python toolchain.

import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// Monthly YYYY.MM.MICRO tags remain valid for retries and historical lookups.
export function parseCalver(tag) {
  const match =
    /^(\d{4})\.(0[1-9]|1[0-2])\.(?:(\d{2})\.([1-9]\d*)|(0|[1-9]\d*))$/.exec(
      tag,
    );
  if (!match) return null;
  const [, year, month, day, run, micro] = match;
  const count = Number(run ?? micro);
  if (!Number.isSafeInteger(count) || Number(year) < 2000) return null;
  if (day) {
    const date = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(day)),
    );
    if (date.getUTCDate() !== Number(day)) return null;
  }
  // Day zero sorts monthly tags before daily tags in the transition month.
  return [Number(year), Number(month), Number(day ?? 0), count];
}

function allTags() {
  return git(["tag", "-l"])
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function currentVersion(tags) {
  const tagged = tags
    .map((tag) => ({ tag, parsed: parseCalver(tag.replace(/^v/, "")) }))
    .filter((t) => t.parsed);
  if (tagged.length === 0) return null;
  tagged.sort((a, b) => {
    for (let i = 0; i < 4; i++) {
      if (b.parsed[i] !== a.parsed[i]) return b.parsed[i] - a.parsed[i];
    }
    return 0;
  });
  return tagged[0].tag;
}

export function nextVersion(tags, now = new Date()) {
  const date = now.toISOString().slice(0, 10).replaceAll("-", ".");
  let highest = 0;
  for (const tag of tags) {
    const name = tag.replace(/^v/, "");
    if (name.startsWith(date + ".")) {
      highest = Math.max(highest, parseCalver(name)?.[3] ?? 0);
    }
  }
  return `${date}.${highest + 1}`;
}

function createTag(version, push) {
  git(["tag", "-a", version, "-m", `Release ${version}`]);
  process.stderr.write(`✓ Tag '${version}' created\n`);
  if (push) {
    git(["push", "origin", version]);
    process.stderr.write(`✓ Tag '${version}' pushed to origin\n`);
  }
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--push") && !args.has("--tag")) {
    process.stderr.write("Error: --push requires --tag\n");
    process.exit(1);
  }

  if (args.has("--current")) {
    const current = currentVersion(allTags());
    if (!current) {
      process.stderr.write("No CalVer tags found\n");
      process.exit(1);
    }
    process.stdout.write(`${current}\n`);
    return;
  }

  const version = nextVersion(allTags());
  process.stdout.write(`${version}\n`);
  if (args.has("--tag")) createTag(version, args.has("--push"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
