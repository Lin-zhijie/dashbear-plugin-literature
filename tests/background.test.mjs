import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createLiteraturePlugin } from "../src/plugin.ts";
import { handleLiteratureBridgeAction } from "../src/bridge/actions.ts";
import { digest } from "../src/library/storage.ts";
import { startLiteratureStandaloneServer } from "../src/standalone/server.ts";

const topics = ["并发对象池", "可编程分组调度"];
const group = (id, name, members = [], extra = {}) => ({ kind: "manual", id, name, members, ...extra });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lit-background-"));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const rel = (...args) => path.join(root, "literature", ...args);
  const write = async (name, value) => {
    await fs.mkdir(path.dirname(rel(name)), { recursive: true });
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    await fs.writeFile(rel(name), raw);
    return raw;
  };
  const read = name => fs.readFile(rel(name), "utf8");
  const paper = (key, category, extra = {}) => write("papers/" + key + "/record.json", { category, ...extra });
  const groups = (...items) => write("groups.json", { schemaVersion: 1, groups: items, extension: 123 });
  const scope = { scopeId: "test", workspaceRoot: root };
  const plugin = createLiteraturePlugin();
  const invoke = (action, payload) => plugin.handleBridgeAction(scope, action, payload);
  const catalog = (refresh = true) => invoke("library.catalog", { scopeId: scope.scopeId, refresh });
  const inspect = () => invoke("background.inspect", {});
  const repair = issues => invoke("background.repair", { ids: issues.map(i => i.id) });
  return { scope, rel, write, read, paper, groups, catalog, inspect, repair, invoke };
}

test("a mixed batch keeps five labels, defers a missing key, preserves source material and verifies from disk", async t => {
  const { paper, groups, rel, write, read, catalog, inspect, repair } = await fixture(t);
  const raw = [];
  for (let i = 0; i < 5; i++) {
    raw.push(await paper("private-" + i, topics[Number(i === 4)], { title: "private title", extra: { i } }));
  }
  const original = await groups(group("g", "private group", ["HARE", "private-0"], { external: true }));
  await write("papers/private-0/report-human.md", "private notes");
  await write("papers/private-0/paper.pdf", "%PDF-1.7");
  await write("briefings/notes.md", "HARE 尚未入库");
  const initial = await catalog(false);
  const { backgroundIssues } = initial;
  assert.equal(backgroundIssues.length, 6);
  assert.equal(backgroundIssues.filter(i => i.mode === "review").length, 5);
  assert.equal(backgroundIssues.filter(i => i.mode === "auto").length, 1);
  assert.equal(initial.localIssues.length + initial.localWarnings.length, 0);
  assert.equal(initial.issues.length + initial.warnings.length, 6);
  assert.deepEqual((await inspect()).backgroundIssues, backgroundIssues);
  assert.doesNotMatch(JSON.stringify(backgroundIssues), /HARE|private|并发|调度|[\\/]/);
  await assert.rejects(fs.access(rel("history")));
  assert.deepEqual(await repair(backgroundIssues), { backgroundIssues: [] });
  assert.deepEqual(await inspect(), { backgroundIssues: [] });
  const current = await catalog(false);
  assert.equal(current.issues.length + current.warnings.length, 0);
  assert.equal(current.collections.find(g => g.name === topics[0]).keys.length, 4);
  assert.deepEqual(current.collections.find(g => g.name === topics[1]).keys, ["private-4"]);
  assert.deepEqual(current.collections.find(g => g.id === "g").keys, ["private-0"]);
  const saved = await read("groups.json");
  const book = JSON.parse(saved);
  assert.equal(book.extension, 123);
  assert.equal(book.groups[0].external, true);
  assert.deepEqual(book.groups[0].pendingMembers, ["HARE"]);
  assert.deepEqual(book.groups[0].members, ["private-0"]);
  assert.equal(await read("history/groups-" + digest(original) + ".json"), original);
  for (let i = 0; i < 5; i++) {
    const dir = "papers/private-" + i;
    assert.deepEqual(JSON.parse(await read(dir + "/record.json")), { title: "private title", extra: { i } });
    assert.equal(await read(dir + "/history/record-" + digest(raw[i]) + ".json"), raw[i]);
  }
  assert.equal(await read("papers/private-0/report-human.md"), "private notes");
  assert.equal(await read("papers/private-0/paper.pdf"), "%PDF-1.7");
  assert.equal(await read("briefings/notes.md"), "HARE 尚未入库");
  assert.deepEqual(await repair(backgroundIssues), { backgroundIssues: [] });
  assert.equal(await read("groups.json"), saved);
  assert.deepEqual(await fs.readdir(rel("history")), ["groups-" + digest(original) + ".json"]);
  await paper("HARE", "survey");
  assert.ok((await catalog()).collections.find(g => g.id === "g").keys.includes("HARE"));
  await paper("two/HARE", "mainstream");
  const ambiguous = await catalog();
  assert.ok(!ambiguous.collections.find(g => g.id === "g").keys.includes("HARE"));
  assert.ok(ambiguous.localIssues.some(i => i.kind === "duplicate_key"));
});

test("strict selection, stale record and group guards, embedded-only writes", async t => {
  const { scope, read, paper, groups, catalog, inspect, invoke, repair } = await fixture(t);
  const a = await paper("a", topics[0]);
  await paper("b", topics[1]);
  await groups(group("f", "旧组", ["absent"]));
  const { backgroundIssues } = await inspect();
  const ids = backgroundIssues.map(i => i.id);
  await assert.rejects(invoke("background.repair", { ids, command: "override" }));
  await assert.rejects(invoke("background.repair", { ids: ["../record"] }));
  await assert.rejects(handleLiteratureBridgeAction(scope, "background.repair", { ids }, "standalone"));
  const b = await paper("b", "survey", { title: "new edit" });
  const updated = await groups(group("f", "新组", ["absent"]));
  await repair(backgroundIssues.filter(i => i.mode === "auto"));
  assert.equal(await read("groups.json"), updated);
  assert.equal(await read("papers/a/record.json"), a);
  const issues = (await catalog()).backgroundIssues;
  await repair(issues.filter(i => i.mode === "review"));
  assert.equal(await read("papers/b/record.json"), b);
  assert.deepEqual((await inspect()).backgroundIssues.map(i => i.code), ["missing_group_member"]);
});

test("different batches do not invalidate unrelated decisions, and old decisions never modify new records", async t => {
  const { paper, groups, read, inspect, repair } = await fixture(t);
  await paper("stable", topics[0]);
  await groups(group("g", "保存", ["pending"]));
  const { backgroundIssues } = await inspect();
  const review = backgroundIssues.find(i => i.mode === "review");
  assert.deepEqual((await repair(backgroundIssues.filter(i => i.mode === "auto"))).backgroundIssues, [review]);
  const edited = await paper("stable", topics[1], { note: "later" });
  const after = await repair([review]);
  assert.equal(await read("papers/stable/record.json"), edited);
  assert.equal(after.backgroundIssues[0].key, review.key);
  assert.notEqual(after.backgroundIssues[0].id, review.id);
  assert.deepEqual(await repair(after.backgroundIssues), { backgroundIssues: [] });
});

test("unreadable, duplicate, protected and ambiguous records are diagnosis only", async t => {
  const { write, paper, read, groups, catalog, repair } = await fixture(t);
  const original = await groups(group("g", "第一组"), group("h", "第二组"),
    group("g1", topics[0], [], { parentId: "g" }), group("h1", topics[0], [], { parentId: "h" }),
    { kind: "smart", id: "s", name: "筛选", all: [{ inGroup: "unknown" }] });
  await paper("a", topics[0]);
  await paper("b", topics[1], { readOnly: true });
  await paper("c", topics[1], { editedBy: "human" });
  await paper("d", "../路径");
  await paper("e", ["可编程分组调度"]);
  await paper("dup", topics[1]);
  await paper("other/dup", topics[1]);
  await write("papers/f/record.json", "not-json");
  const { backgroundIssues, localIssues, localWarnings } = await catalog();
  assert.ok(backgroundIssues.length >= 8);
  assert.ok(backgroundIssues.every(i => i.mode === "observe"));
  assert.ok(localIssues.some(i => i.kind === "record_unreadable"));
  assert.equal(localWarnings.length, 1);
  assert.deepEqual((await repair(backgroundIssues)).backgroundIssues, backgroundIssues);
  assert.equal(await read("groups.json"), original);
  assert.equal(await read("papers/f/record.json"), "not-json");
});

test("existing folder is reused and unsafe history prevents any metadata edit", async t => {
  const { rel, read, paper, catalog, inspect, repair } = await fixture(t);
  const original = await paper("a", topics[0]);
  await fs.mkdir(rel("papers", topics[0]));
  await fs.mkdir(rel("other"));
  const history = rel("papers", "a", "history");
  await fs.symlink(rel("other"), history, process.platform === "win32" ? "junction" : "dir");
  const { backgroundIssues } = await inspect();
  assert.equal(backgroundIssues[0].mode, "auto");
  await assert.rejects(repair(backgroundIssues), /链接/);
  assert.equal(await read("papers/a/record.json"), original);
  assert.deepEqual(await fs.readdir(rel("other")), []);
  await assert.rejects(fs.access(rel("groups.json")));
  await fs.unlink(history);
  assert.deepEqual(await repair(backgroundIssues), { backgroundIssues: [] });
  const { collections } = await catalog();
  assert.equal(collections.length, 1);
  assert.deepEqual(collections[0].keys, ["a"]);
  assert.equal(collections[0].folder, topics[0]);
});

test("standalone HTTP bridge retains diagnostics and refuses background repair, even with a current ID", async t => {
  const { scope, paper, read } = await fixture(t);
  const original = await paper("a", topics[0]);
  const root = scope.workspaceRoot;
  const server = await startLiteratureStandaloneServer({
    port: 0, configPath: path.join(root, "test-config.json"), defaultWorkspace: root,
  });
  try {
    const invoke = (action, payload) => fetch(new URL("/api/bridge/invoke", server.uiUrl), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, payload }),
    });
    const listing = await (await invoke("library.catalog", { scopeId: root })).json();
    assert.equal(listing.issues[0].kind, "unknown_category");
    assert.equal(listing.backgroundManaged, undefined);
    const result = await invoke("background.repair", { ids: [listing.backgroundIssues[0].id] });
    assert.equal(result.status, 400);
    assert.match(await result.text(), /Unknown literature bridge action/);
    assert.equal(await read("papers/a/record.json"), original);
  } finally {
    await server.close();
  }
});
