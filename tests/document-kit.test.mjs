import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareMarkdown, resolveRunRelativeImagePath } from "@dashbear/document-kit";
import { documentPath, literatureImages } from "../src/ui/documents.ts";
import { startLiteratureStandaloneServer } from "../src/standalone/server.ts";

test("报告、精读和笔记按文档目录解析，允许跨模块但不可越出工作区", async () => {
  const read = literatureImages({ resolveAssetUrl: rel => "/assets/" + rel });
  for (const [file, rel] of [
    ["literature/briefings/topic/briefing.md", "../../figures/图%201.png"],
    ["literature/briefings/overview.md", "../figures/图%201.png"],
    ["literature/papers/key/report-ai.md", "../../figures/图%201.png"],
    ["papers/key/report-human.md", "../../figures/图%201.png"],
  ]) {
    const doc = documentPath(file);
    assert.equal(await read(resolveRunRelativeImagePath(doc, rel)), "/assets/literature/figures/图 1.png");
    const { html } = prepareMarkdown("![图](" + rel + ")\n\n表格之后", doc);
    assert.match(html, /db-md-image-pending/);
    assert.match(html, /表格之后/);
    assert.doesNotMatch(prepareMarkdown("![外部](../../../../a.png)", doc).html, /db-md-image-pending/);
  }
  await assert.rejects(read("file.html"), /不支持/);
  const path = documentPath("literature/briefings/pc-receiver.md");
  const resolved = resolveRunRelativeImagePath(path, "../../runs/explore/demo/artifacts/path.png");
  assert.equal(resolved, "runs/explore/demo/artifacts/path.png");
  const workspace = literatureImages({ resolveWorkspaceImageUrl: file => "/preview/" + file });
  assert.equal(await workspace(resolved), "/preview/runs/explore/demo/artifacts/path.png");
});

test("独立资源服务处理中文、空格、大图、跨目录与目录链接", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kit-library-"));
  const dir = path.join(root, "literature", "briefings");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "图 1.png"), "fixture");
  await fs.writeFile(path.join(dir, "large.png"), Buffer.alloc(4 * 1024 * 1024 + 1));
  await fs.mkdir(path.join(root, "outside"));
  await fs.writeFile(path.join(root, "outside", "file.png"), "outside");
  await fs.symlink(path.join(root, "outside"), path.join(dir, "link"), process.platform === "win32" ? "junction" : "dir");
  const server = await startLiteratureStandaloneServer({ defaultWorkspace: root, configPath: path.join(root, "config.json"), port: 0 });
  t.after(async () => { await server.close(); await fs.rm(root, { recursive: true, force: true }); });
  const get = file => fetch(server.uiUrl + "assets/literature/briefings/" + file);
  const response = await get("图%201.png");
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.equal(await response.text(), "fixture");
  assert.equal((await get("large.png")).status, 200);
  const { previewBase } = await (await fetch(server.uiUrl + "api/state?view=library")).json();
  const preview = file => fetch(new URL(previewBase + file, server.uiUrl));
  assert.equal(await (await preview("outside/file.png?image=1")).text(), "outside");
  assert.equal((await preview("literature/briefings/large.png?image=1")).status, 200);
  await fs.writeFile(path.join(root, "outside", "page.html"), "<script>alert(1)</script>");
  assert.match((await preview("outside/page.html")).headers.get("content-type"), /^text\/plain/);
  assert.equal((await preview("outside/page.html?image=1")).status, 415);
  await fs.symlink(path.dirname(root), path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.equal((await preview("escape/" + path.basename(root) + "/missing")).ok, false);
  assert.equal((await preview("..%2Fno-access")).ok, false);
  assert.equal((await get("missing.png")).status, 404);
  assert.equal((await get("link/file.png")).ok, false);
});
