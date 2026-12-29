import path from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath } from "vite";

const pkgRoot = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.DASHBEAR_HOST_PACKAGES;
const name = "@dashbear/document-kit";
const origin = host ? "host" : "standalone";
// Resolve the chosen package once, including its CSS and subpath exports.
// A host build must fail clearly if the supplied source is incomplete.
const root = realpathSync(host ? path.resolve(host, "document-kit") : path.join(pkgRoot, "node_modules", name));
const kit = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
if (kit.name !== name) throw Error("文档组件包名称错误 " + root);
if (!/^0\.1\.\d+$/.test(kit.version)) throw Error("文献插件需要 @dashbear/document-kit 0.1.x，当前版本 " + kit.version);
const assetsEntry = kit.exports["./pdf-assets"];
if (!assetsEntry) throw Error("文献插件需要带 PDF 阅读器的文档组件包，请同步更新主平台。");
const { pdfAssets } = await import(pathToFileURL(path.resolve(root, assetsEntry)).href);
const alias = Object.entries(kit.exports as Record<string, string>).map(([key, entry]) => ({
  find: name + key.slice(1),
  replacement: normalizePath(path.resolve(root, entry)),
})).sort((a, b) => b.find.length - a.find.length);

if (host) {
  const tokens = realpathSync(path.resolve(host, "ui-tokens"));
  const meta = JSON.parse(readFileSync(path.join(tokens, "package.json"), "utf8"));
  for (const key of ["./side-rail", "./side-rail.css"]) {
    if (!meta.exports?.[key]) throw Error("请同步更新主平台 @dashbear/ui-tokens。");
    alias.push({ find: "@dashbear/ui-tokens" + key.slice(1), replacement: normalizePath(path.resolve(tokens, meta.exports[key])) });
  }
}

export default defineConfig({
  root: pkgRoot,
  base: "./",
  resolve: { alias, dedupe: ["react", "react-dom"] },
  plugins: [react(), pdfAssets(), {
    name: "document-kit-source",
    generateBundle() {
      const ids = [...this.getModuleIds()].map(normalizePath);
      if (!ids.includes(normalizePath(path.resolve(root, kit.exports["."])))) {
        this.error("未从选定的文档组件包构建");
      }
      const source = JSON.stringify({ name, version: kit.version, origin });
      this.emitFile({ type: "asset", fileName: "document-kit.json", source });
      console.log("DocumentKit", origin, kit.version);
    },
  }],
  build: {
    outDir: path.resolve(pkgRoot, "dist-ui"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
