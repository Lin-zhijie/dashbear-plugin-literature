// This is the prebuilt package's installer. Source installations use ../setup.mjs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) throw Error("请安装 Node.js 24 或 22.12 及以上版本。");
const read = name => JSON.parse(readFileSync(path.join(root, name), "utf8"));
const release = read("release.json");
assert.equal(release.schemaVersion, 1);
for (const [name, sha] of Object.entries(release.files)) {
  assert.match(name, /^[\w.-]+(?:\/[\w.-]+)*$/);
  assert.ok(!name.split("/").some(p => p === "." || p === ".."));
  const file = path.join(root, name);
  assert.ok(lstatSync(file).isFile(), name);
  assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), sha, "文件校验失败 " + name);
}
const manifest = read("dashbear-plugin.json");
assert.equal(manifest.id, "literature");
assert.equal(manifest.version, release.version);
assert.equal(read("package.json").version, release.version);
const { createDashBearPlugin } = await import("../dist/dashbear-entry.js");
assert.equal(createDashBearPlugin().manifest.version, release.version);
const run = (...args) => execFileSync(process.execPath, args, { cwd: root, windowsHide: true, encoding: "utf8" });
assert.deepEqual(JSON.parse(run("dist/cli/main.js", "--help", "--json")).catalog, read(manifest.cli.catalog));
console.log("文献台 " + manifest.version + " 已就绪。");
if (!process.argv.includes("--embedded")) {
  process.stdout.write(run("scripts/install-cli.mjs"));
  console.log('独立运行请执行 node dist/standalone/cli.js --root "<课题目录>" --open');
}
