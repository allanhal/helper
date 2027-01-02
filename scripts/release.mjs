#!/usr/bin/env node
/**
 * Full release of Meeting Helper, run on the Mac that has the signing certificate.
 *
 *   1. Builds and packages the signed DMG
 *   2. Commits, pushes, and creates the GitHub release with that DMG. The new tag makes
 *      .github/workflows/release.yml add the Windows and Linux files
 *   3. Waits for those files, then points the website at the new version and pushes it
 *
 * Usage (commit your changes first; the version goes up by itself):
 *   pnpm release                      # patch
 *   pnpm release --minor | --major
 *   pnpm release --website-only       # only step 3, for the version in package.json
 */
import { execFileSync } from "child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, ...args) => {
  console.log(`\n> ${command} ${args.join(" ")}`);
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
};
const read = (command, ...args) => execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
const args = process.argv.slice(2);
const version = () => JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
// GitHub turns spaces in file names into dots
const assets = (v) => ({
  DOWNLOAD_URL: `Meeting.Helper-${v}-arm64.dmg`,
  WINDOWS_URL: `Meeting.Helper-${v}-win-x64.exe`,
  LINUX_DEB_URL: `Meeting.Helper-${v}-linux-x64.deb`,
  LINUX_APPIMAGE_URL: `Meeting.Helper-${v}-linux-x64.AppImage`,
});

if (!args.includes("--website-only")) {
  if (process.platform !== "darwin") throw new Error("Releases start on the Mac that has the signing certificate");
  if (read("git", "status", "--porcelain")) throw new Error("Commit your changes first");

  const level = args.find((a) => a === "--minor" || a === "--major");
  run("node", "scripts/bump-version.mjs", ...(level ? [level] : []));
  run("pnpm", "run", "build");
  run("pnpm", "exec", "electron-builder", "--mac", "--publish", "never");

  const v = version();
  const dmg = path.join(mkdtempSync(path.join(os.tmpdir(), "helper-release-")), assets(v).DOWNLOAD_URL);
  copyFileSync(path.join(root, "release", `Meeting Helper-${v}-arm64.dmg`), dmg);
  run("git", "commit", "-am", `Release Meeting Helper v${v}`);
  run("git", "push");
  run("gh", "release", "create", `v${v}`, dmg, "--target", read("git", "rev-parse", "HEAD"), "--title", `Meeting Helper v${v}`, "--generate-notes");
}

const v = version();
console.log("\nWaiting for the Windows and Linux files...");
const deadline = Date.now() + 60 * 60_000;
for (;;) {
  const there = read("gh", "release", "view", `v${v}`, "--json", "assets", "-q", ".assets[].name").split("\n");
  const missing = Object.values(assets(v)).filter((name) => !there.includes(name));
  if (missing.length === 0) break;
  if (Date.now() > deadline) {
    throw new Error(`Still missing: ${missing.join(", ")}. Check the Release workflow, then run: pnpm release --website-only`);
  }
  await new Promise((resolve) => setTimeout(resolve, 20_000));
}

const pagePath = path.join(root, "landing/src/app/page.tsx");
let page = readFileSync(pagePath, "utf8");
const replace = (pattern, text) => {
  if (!pattern.test(page)) throw new Error(`Not found on the website: ${pattern}`);
  page = page.replace(pattern, text);
};
for (const [name, file] of Object.entries(assets(v))) {
  replace(new RegExp(`const ${name} = ".*";`), `const ${name} = "https://github.com/allanhal/helper/releases/download/v${v}/${file}";`);
}
replace(/hero_badge: "v[\d.]+ — FREE"/, `hero_badge: "v${v} — FREE"`);
replace(/hero_badge: "v[\d.]+ — GRATUITO"/, `hero_badge: "v${v} — GRATUITO"`);
replace(/v[\d.]+<\/span>/, `v${v}</span>`);
writeFileSync(pagePath, page);
if (read("git", "status", "--porcelain", "landing")) {
  run("git", "commit", "-m", `Offer Meeting Helper v${v} on the website`, "landing/src/app/page.tsx");
  run("git", "push");
}
console.log(`\nReleased v${v}. Deploy the website with: pnpm ship`);
