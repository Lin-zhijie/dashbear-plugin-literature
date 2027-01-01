// Produce a prebuilt plugin without copying a working tree or the developer's dist/.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tempDir } from "@dashbear/user-data";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { build as buildUi } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(process.argv[2] ?? "release");
process.chdir(root);
const json = file => JSON.parse(readFileSync(file, "utf8"));
const encode = obj => JSON.stringify(obj, null, 2) + "\n";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const manifest = json("dashbear-plugin.json");
const { name, version, type, bin } = json("package.json");
const lock = json("package-lock.json").packages;
assert.equal(name, "dashbear-plugin-literature");
assert.equal(manifest.id, "literature");
assert.equal(manifest.schemaVersion, 1);
assert.equal(version, manifest.version);
assert.equal(lock[""].version, version);
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(manifest.cli.executable, "dashbear-literature");
if (process.env.DASHBEAR_HOST_PACKAGES) throw Error("请取消 DASHBEAR_HOST_PACKAGES，以锁定的文档组件构建独立发行包。");

// Restrict archives to sorted, ASCII, regular files. No filesystem timestamps,
// uid/gid, host-specific metadata, directory records or symlink targets.
function archive(files) {
  const chunks = [];
  for (const name of [...files.keys()].sort()) {
    const bytes = files.get(name);
    assert.match(name, /^[\w.-]+(?:\/[\w.-]+)*$/);
    assert.ok(name.length <= 100 && !name.split("/").some(s => s === "." || s === ".."), name);
    const h = Buffer.alloc(512);
    const octal = (n, width) => n.toString(8).padStart(width - 1, "0") + "\0";
    h.write(name);
    h.write(octal(0o644, 8) + octal(0, 8) + octal(0, 8) + octal(bytes.length, 12) + octal(0, 12), 100);
    h.write("        0", 148);
    h.write("ustar\0" + "00", 257);
    h.write(octal(h.reduce((a, b) => a + b, 0), 7) + " ", 148);
    chunks.push(h, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

const stage = mkdtempSync(path.join(tempDir(), "literature-release-"));
const put = (name, data) => {
  assert.ok(!path.isAbsolute(name) && !name.split(/[\\/]/).includes(".."), name);
  const file = path.join(stage, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: "wx" });
};
const copyText = (src, dest) => put(dest, readFileSync(src, "utf8").replace(/\r\n/g, "\n"));
const files = new Map();
function collect(dir = "") {
  for (const entry of readdirSync(path.join(stage, dir), { withFileTypes: true })) {
    const name = dir + entry.name;
    assert.ok(!entry.name.startsWith(".") && !entry.name.endsWith(".map"), name);
    if (entry.isDirectory()) { collect(name + "/"); continue; }
    assert.ok(entry.isFile(), name);
    const bytes = readFileSync(path.join(stage, name));
    if (/\.(?:m?js|json|py|md|css|html|txt)$/i.test(name)) {
      const text = bytes.toString("utf8");
      if (/(?:\b[A-Z]:[\\/]+(?:Users|workspace)[\\/]+|\/(?:Users|home)\/[^/\s]+\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|github_pat_[a-z0-9_]{30,}|gh[pousr]_[a-z0-9]{30,}|top_[a-f0-9-]{36}|sourceMappingURL=data:)/i.test(text)) {
        throw Error("发现本机路径、身份信息或内联源码映射 " + name);
      }
    }
    files.set(name, bytes);
  }
}
try {
  put("dashbear-plugin.json", encode(manifest));
  assert.equal(manifest.expert.icon, "literature.png");
  assert.equal(manifest.expert.instructions, "literature.md");
  put(manifest.expert.icon, readFileSync(manifest.expert.icon));
  copyText(manifest.expert.instructions, manifest.expert.instructions);
  copyText("page.md", "page.md");
  put("package.json", encode({
    name, version, type, private: true, bin, engines: { node: ">=22.12.0" },
    exports: "./dist/index.js",
    scripts: { setup: "node scripts/setup.mjs", start: "node dist/standalone/cli.js",
      desktop: "node dist/standalone/cli.js --open", "install:cli": "node scripts/install-cli.mjs" },
  }));
  for (const file of ["setup.mjs", "install-cli.mjs"]) copyText("scripts/release/" + file, "scripts/" + file);
  copyText("docs/RELEASE.md", "README.md");
  copyText("src/core/literature-download-worker.py", "dist/core/literature-download-worker.py");
  for (const guide of ["master-guide", "corpus-practice", "dir-cs", "dir-ic", "dir-netcomm", "dir-neural-networks",
    "platform-observations", "workflow-literature-survey", "workflow-paper-deep-read"]) {
    copyText("guidance/" + guide + ".md", "guidance/" + guide + ".md");
  }

  // Shared chunks live next to the download worker. All entry points retain
  // their relative URLs to guidance, CLI, standalone UI and host registration.
  const server = await build({
    absWorkingDir: root,
    entryPoints: ["src/dashbear-entry.ts", "src/index.ts", "src/cli/main.ts", "src/standalone/cli.ts"],
    outbase: "src", outdir: "dist", chunkNames: "core/[name]-[hash]",
    bundle: true, splitting: true, format: "esm", platform: "node", target: "node22",
    banner: { js: 'import {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);' },
    minify: true, keepNames: true, legalComments: "eof", metafile: true, write: false,
  });
  for (const file of server.outputFiles) put(path.relative(root, file.path), file.contents);
  const packages = new Set();
  function include(id) {
    const match = id.replaceAll("\\", "/").match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match) packages.add(match[1]);
  }
  for (const id of Object.keys(server.metafile.inputs)) include(id);
  await buildUi({
    configFile: path.join(root, "vite.config.ts"), mode: "production", envFile: false, envDir: false,
    publicDir: false, logLevel: "error",
    build: { outDir: path.join(stage, "dist-ui"), emptyOutDir: false, sourcemap: false,
      rollupOptions: { plugins: [{ name: "release-dependencies", generateBundle(_, bundle) {
        for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") Object.keys(chunk.modules).forEach(include);
      } }] } },
  });
  const kit = json(path.join(stage, "dist-ui/document-kit.json"));
  assert.equal(kit.origin, "standalone");
  assert.equal(kit.version, lock["node_modules/@dashbear/document-kit"].version);
  packages.add("@dashbear/document-kit");
  packages.add("pdfjs-dist");
  const notices = ["# 文献分发组件", "", "PDF.js 所附字体、字符映射和 WebAssembly 组件的许可文件随资源保存在 dist-ui/pdfjs/。", ""];
  for (const pkg of [...packages].sort()) {
    const dir = "node_modules/" + pkg;
    const meta = json(dir + "/package.json");
    assert.equal(lock[dir]?.version, meta.version, "请按锁文件安装 " + pkg);
    if (pkg === "@dashbear/document-kit" || pkg === "@dashbear/ui-tokens") {
      notices.push("- " + pkg + " " + meta.version + " 由 DashBear 主平台提供，采用 Apache-2.0。许可文本见 dist-ui/pdfjs/LICENSE。");
      continue;
    }
    const license = readdirSync(dir).find(f => /^licen[cs]e(?:\.(?:md|txt))?$/i.test(f));
    assert.ok(license, "缺少许可文本 " + pkg);
    const dest = "licenses/" + pkg.replace("@", "").replace("/", "-") + ".txt";
    copyText(dir + "/" + license, dest);
    notices.push("- " + pkg + " " + meta.version + " (" + meta.license + ") [" + license + "](" + dest + ")");
  }
  put("THIRD_PARTY_NOTICES.md", notices.join("\n") + "\n");
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, ["dist/cli/main.js", ...args], {
    cwd: stage, windowsHide: true, encoding: "utf8",
  }));
  assert.equal(cli("--version").version, version);
  const { catalog } = cli("--help", "--json");
  assert.ok(catalog.schemaVersion === 1 && catalog.commands.length > 0);
  put("dist/cli/catalog.json", encode(catalog));
  collect();
  const hashes = Object.fromEntries([...files.keys()].sort().map(key => [key, sha(files.get(key))]));
  files.set("release.json", Buffer.from(encode({ schemaVersion: 1, version, files: hashes })));
  const data = archive(files);
  mkdirSync(output, { recursive: true });
  const file = path.join(output, name + "-" + version + ".tar.gz");
  writeFileSync(file, data);
  console.log(encode({ file, version, sha256: sha(data), size: data.length, files: files.size, kit }));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
