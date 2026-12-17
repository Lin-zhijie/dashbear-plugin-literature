import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleLiteratureBridgeAction } from "../src/bridge/actions.ts";

test("报告数量与列表共用文件规则，计数不读正文，刷新反映增删", async t => {
  const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "literature-reports-"));
  t.after(() => fs.rm(workspaceRoot, { recursive: true, force: true }));
  const root = path.join(workspaceRoot, "literature", "briefings");
  const list = (countOnly, mode = "embedded") =>
    handleLiteratureBridgeAction({ workspaceRoot }, "briefings.list", { countOnly }, mode);
  assert.deepEqual(await list(true), { count: 0 });
  for (const file of [
    "README.md", "direct.MD", "notes.txt", "figure.png", "assets/plot.png",
    "a/briefing.md", "a/README.md", "b/README.md", "b/index.md", "c/index.md",
  ]) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, "# " + file);
  }
  const read = t.mock.method(fs, "readFile");
  for (const mode of ["embedded", "standalone"]) {
    assert.deepEqual(await list(true, mode), { count: 4 });
  }
  assert.equal(read.mock.callCount(), 0);
  const scan = await list(false);
  assert.deepEqual(scan.entries.map(e => e.title).sort(), ["a/briefing.md", "b/README.md", "c/index.md", "direct.MD"]);
  await fs.unlink(path.join(root, "direct.MD"));
  assert.deepEqual(await list(true), { count: 3 });
  await fs.writeFile(path.join(root, "new.md"), "# New");
  assert.deepEqual(await list(true), { count: 4 });
});
