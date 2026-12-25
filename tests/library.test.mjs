import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ingest } from "../src/library/ingest.ts";
import {
  parseCollection,
  sources,
  resolveReference,
} from "../src/library/import.ts";
import {
  catalog,
  mutateGroup,
  selectGroups,
  locate,
  recordAt,
} from "../src/library/catalog.ts";
import { libraryAction } from "../src/bridge/library.ts";
import { createLiteraturePlugin } from "../src/plugin.ts";
import { startLiteratureStandaloneServer } from "../src/standalone/server.ts";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "dashlit-test-"));
process.env.DASHBEAR_LITERATURE_CONFIG = path.join(temp, "config.json");
after(async () => {
  if (
    path.dirname(temp) === path.resolve(os.tmpdir()) &&
    path.basename(temp).startsWith("dashlit-test-")
  )
    await fs.rm(temp, { recursive: true, force: true });
});
const fixture = async () => fs.mkdtemp(path.join(temp, "test-"));
const pdf = (id, tail = "") =>
  Buffer.from(
    "%PDF-1.7\n<prism:doi>" + id + "</prism:doi>\n" + tail + "\n%%EOF",
  );
const write = async (file, text) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return file;
};
const group = async (root, name, rest = {}) =>
  (await mutateGroup(root, { action: "create", name, ...rest })).group.id;

test("overlapping groups, live rules, suggestions, immutable provenance", async () => {
  const root = await fixture();
  const [g, h] = await Promise.all([
    group(root, "图学习", { aliases: ["graph"] }),
    group(root, "评测基准"),
  ]);
  const smart = await group(root, "待精读", {
    all: [{ inGroup: g, hasAiReport: false }],
  });
  const input = ["A", "B", "C", "D"].map((letter) => ({
    data: {
      doi: "10.1234/" + letter,
      title: "Graph benchmark " + letter,
      keywords: ["network"],
    },
  }));
  const batch = await ingest(root, input, { round: 1 });
  assert.ok(batch.ok, JSON.stringify(batch));
  const keys = batch.results.map((r) => r.key);
  assert.equal(batch.results[0].suggestions[0].id, g);
  await mutateGroup(root, { action: "add", id: g, keys: keys.slice(0, 2) });
  await mutateGroup(root, { action: "add", id: h, keys: [keys[0], keys[2]] });
  const before = await catalog(root);
  assert.deepEqual(
    [g, h, smart, "ungrouped"].map((id) => selectGroups(before, [id]).length),
    [2, 2, 2, 1],
  );
  assert.equal(selectGroups(before, [g, h]).length, 3);
  assert.equal(selectGroups(before, [g, h], true).length, 1);
  const dir = path.join(root, before.entries.find(e=>e.key===keys[0]).directory);
  await write(path.join(dir, "report-ai.md"), "# Experimental evidence");
  const human = await write(path.join(dir, "report-human.md"), "only human");
  const second = await ingest(root, [input[0]], { round: 2, groups: [g, h] });
  assert.equal(second.summary.reused, 1);
  assert.equal(selectGroups(await catalog(root), [smart]).length, 1);
  const p = await group(root, "Parent");
  await mutateGroup(root, { action: "move", id: g, parent: p });
  assert.equal(selectGroups(await catalog(root), [p]).length, 2);
  await assert.rejects(mutateGroup(root, { action: "move", id: p, parent: g }));
  await mutateGroup(root, { action: "rename", id: g, name: "图" });
  await mutateGroup(root, { action: "delete", id: g });
  const snapshot = await catalog(root);
  assert.equal(snapshot.entries.length, 4);
  assert.equal(
    snapshot.entries.find((e) => e.key === keys[0]).provenance.surveyRound,
    1,
  );
  const moved = snapshot.entries.find(e=>e.key===keys[0]);
  assert.equal(await fs.readFile(path.join(root,moved.directory,path.basename(human)), "utf8"), "only human");
});
test("local reference, relocate by hash, upgrade to copy, reject conflicting PDF", async () => {
  const root = await fixture(),
    dir = await fixture(),
    doi = "10.1234/xyz";
  const file = await write(path.join(dir, "测试.pdf"), pdf(doi));
  const rows = await sources(root, dir);
  const preview = await ingest(root, rows, { dryRun: true });
  assert.equal(preview.summary.preview, 1, JSON.stringify(preview));
  assert.deepEqual(await fs.readdir(root), []);
  const saved = await ingest(root, rows, {});
  assert.equal(saved.summary.added, 1, JSON.stringify(saved));
  assert.match(saved.next.join(" "), /library triage.*--group/);
  assert.doesNotMatch(String(preview.next), /library triage/);
  const [entry] = (await catalog(root)).entries;
  assert.ok(entry.reference);
  assert.equal(entry.materialState, "reference");
  const { record } = await recordAt(root, entry);
  assert.ok(!JSON.stringify(record).includes(JSON.stringify(dir).slice(1, -1)));
  assert.equal(await resolveReference(record.material), file);
  const moved = path.join(dir, "renamed.pdf");
  await fs.rename(file, moved);
  await assert.rejects(resolveReference(record.material));
  assert.equal((await catalog(root)).entries[0].materialState, "brokenReference");
  const other = await write(file, pdf(doi, "changed"));
  await assert.rejects(locate(root, entry.key, other));
  await locate(root, entry.key, moved);
  assert.equal(
    (await ingest(root, await sources(root, moved), { mode: "copy" })).summary
      .supplemented,
    1,
  );
  assert.equal(
    (await ingest(root, await sources(root, other), { mode: "copy" })).summary
      .failed,
    1,
  );
  const upgraded = (await catalog(root)).entries[0];
  assert.equal(upgraded.materialState, "managed");
  const history = (await recordAt(root, upgraded)).record.evidence.history;
  assert.equal(history[0].relativePath, "renamed.pdf");
  assert.equal(history[0].sha256, record.material.sha256);
  const dest = path.join(root, entry.directory, "paper.pdf");
  assert.deepEqual(await fs.readFile(dest), pdf(doi));
  assert.deepEqual(await fs.readFile(moved), pdf(doi));
  assert.equal((await catalog(root)).entries.length, 1);
});
test("HTTP success, reuse without network, mismatch isolated from published PDFs", async () => {
  const root = await fixture(),
    doi = "10.1234/abcd";
  let requests = 0;
  const runtime = {
    fetchFn: async () => {
      requests++;
      return new Response(pdf(doi), {
        headers: { "content-type": "application/pdf" },
      });
    },
  };
  const add = (id) =>
    ingest(
      root,
      [{ data: { doi: id, url: "https://example.org/" + id + ".pdf" } }],
      { online: true, engine: "http" },
      runtime,
    );
  const result = await add(doi);
  assert.equal(result.summary.added, 1, JSON.stringify(result));
  assert.equal(result.results[0].identity, "verified");
  const count = requests;
  assert.equal((await add(doi)).summary.reused, 1);
  assert.equal(requests, count);
  const bad = await add("10.1234/other");
  assert.equal(bad.summary.review, 1, JSON.stringify(bad));
  assert.equal(bad.downloadProgress.pendingDownloads, 1);
  const pending = (await catalog(root)).entries.find(e => e.key === bad.results[0].key);
  assert.equal(pending.gap.kind, "qa_mismatch");
  assert.equal(pending.materialState, "none");
  assert.equal(pending.facts.reviewCandidate, null);
  await assert.rejects(fs.access(path.join(root, "literature/qa-failed")));
  assert.deepEqual(await fs.readdir(path.join(root, "literature/.staging")), []);
  assert.equal((await catalog(root)).counts.withPdf, 1);
});
test("legacy folders, auto rule and import failures are local to rows", async () => {
  const root = await fixture(),
    dir = path.join(root, "literature", "papers", "旧组", "abc");
  await write(
    path.join(dir, "record.json"),
    JSON.stringify({ title: "legacy", doi: "10.1234/old" }),
  );
  assert.equal(selectGroups(await catalog(root), ["旧组"]).length, 1);
  const id = await group(root, "New", { auto: [{ keyword: "graph" }] });
  const batch = await ingest(
    root,
    [
      { data: { title: "Graph model", doi: "10.1234/new" } },
      { data: { doi: "bad" } },
    ],
    {},
  );
  assert.equal(batch.summary.failed, 1);
  assert.equal(selectGroups(await catalog(root), [id]).length, 1);
  assert.equal(selectGroups(await catalog(root), ["旧组"]).length, 1);
  assert.equal(
    parseCollection("x.bib", "@article{key, title={A {test}}, year={2020}}")[0]
      .title,
    "A test",
  );
  assert.equal(
    parseCollection("x.ris", "TY  - JOUR\nTI  - Book\nER  -\n")[0].title,
    "Book",
  );
  assert.equal(parseCollection("x.jsonl", '{"title":"A"}\n{')[1], null);
  await assert.rejects(
    libraryAction({ workspaceRoot: root, scopeId: "test" }, "library.group", {
      scopeId: "changed",
    }),
  );
});

test("embedded bootstrap is the sole MCP, standalone HTTP bridge honors scope", async () => {
  const plugin = createLiteraturePlugin();
  const registered = [];
  let guide;
  plugin.registerMcpTools(
    {
      registerTool: (n, s, f) => {
        registered.push(n);
        guide = f;
      },
    },
    { mode: "embedded", traceSink: { write() {} } },
    { id: "test", kind: "local", allowedRoots: [] },
  );
  assert.deepEqual(registered, ["literature_get_guidance"]);
  assert.deepEqual(plugin.manifest.layer1.tools, registered);
  const response = (await guide({ category: "bootstrap" })).structuredContent;
  const bootstrap = response.philosophy;
  assert.ok(["native", "node", "missing"].includes(response.cli.kind));
  assert.match(bootstrap, /dashbear-literature add/);
  assert.match(bootstrap, /MCP 工具 literature_get_guidance/);
  assert.match(bootstrap, /library list --root W --pending-downloads/);
  const root = await fixture();
  const server = await startLiteratureStandaloneServer({
    port: 0,
    configPath: path.join(temp, "server.json"),
    defaultWorkspace: root,
  });
  try {
    assert.equal("endpoint" in server, false);
    const state = await (await fetch(new URL("/api/state?view=library", server.uiUrl))).json();
    assert.equal("endpoint" in state, false);
    for (const url of ["/mcp", "/api/clients", "/api/clients/codex/inspect"])
      assert.equal((await fetch(new URL(url, server.uiUrl))).status, 404);
    const invoke = async (action, payload) => {
      const res = await fetch(new URL("/api/bridge/invoke", server.uiUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          payload: { scopeId: root, ...payload },
        }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      return res.json();
    };
    const { id: token } = await invoke("library.upload.start");
    const file = pdf("10.1234/example"),
      name = "本地.pdf";
    await invoke("library.upload.chunk", {
      token,
      index: 0,
      name,
      offset: 0,
      data: file.toString("base64"),
    });
    const result = await invoke("library.ingest", {
      token,
      files: [{ name, size: file.length }],
    });
    assert.equal(result.summary.added, 1, JSON.stringify(result));
    const scan = await createLiteraturePlugin().handleBridgeAction(
      { workspaceRoot: root, scopeId: "topic-1" },
      "library.catalog",
      { scopeId: "topic-1" },
    );
    assert.equal(scan.counts.withPdf, 1);
    const key = scan.entries[0].key;
    await invoke("library.triage", { key, depth: "skim", note: "术语" });
    assert.equal((await invoke("library.catalog", { refresh: true })).entries[0].reading.note, "术语");
    await createLiteraturePlugin().handleBridgeAction(
      { workspaceRoot: root, scopeId: "topic-1" }, "library.triage",
      { scopeId: "topic-1", key, depth: "excluded", note: "偏题" },
    );
    assert.equal((await catalog(root)).entries[0].reading.depth, "excluded");
  } finally {
    await server.close();
  }
});
const cli = (argv, input, code = 0) => {
  const r = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/cli/main.ts", ...argv, "--json"],
    { input: JSON.stringify(input) ?? "", encoding: "utf8", timeout: 20000 },
  );
  assert.equal(r.status, code, r.stdout + r.stderr);
  return JSON.parse(r.stdout);
};
test("pending downloads follow disk changes, external references, scope and paging", async () => {
  const root = await fixture();
  const dir = path.join(root, "literature", "papers", "legacy");
  const checkedAt = "2026-01-02T00:00:00Z";
  for (const [key, data] of Object.entries({
    a: { surveyRound: 2, doi: "10.1234/test", evidence: { downloadStatus: "verification_required", checkedAt } },
    b: { surveyRound: 3 },
    c: { surveyRound: 2, material: { kind: "reference" } },
    d: { surveyRound: 2, evidence: { downloadStatus: "failed" } },
  })) await write(path.join(dir, key, "record.json"), JSON.stringify({title: key, ...data}));
  await write(path.join(dir, "d", "paper.pdf"), pdf("10.1234/d"));
  const list = ["library", "list", "--root", root, "--pending-downloads"];
  const first = cli([...list, "--limit", "1"]);
  assert.deepEqual(first.downloadProgress, {
    total: 4, withPdf: 1, externalReferences: 1, pendingDownloads: 2,
  });
  assert.equal(first.total, 2);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.entries[0].targetPath, "literature/papers/legacy/a/paper.pdf");
  assert.equal(first.entries[0].downloadStatus, "verification_required");
  assert.equal(first.entries[0].checkedAt, checkedAt);
  assert.equal(first.entries[0].doi, "10.1234/test");
  const second = cli([...list, "--offset", "1"]);
  assert.deepEqual(second.entries.map(e => e.key), ["b"]);
  assert.equal(second.nextOffset, null);
  await write(path.join(root, first.entries[0].targetPath), pdf("10.1234/test"));
  const after = cli([...list, "--round", "2"]);
  assert.deepEqual(after.downloadProgress, {
    total: 3, withPdf: 2, externalReferences: 1, pendingDownloads: 0,
  });
  assert.deepEqual(after.entries, []);
});
test("CLI stdout, dry-run safety, guidance, explicit roots, delivery failure", async () => {
  const root = await fixture();
  assert.match(
    cli(["guide", "bootstrap"]).philosophy,
    /dashbear-literature add/,
  );

  const { catalog: spec, help } = cli(["--help"]);
  assert.equal(spec.schemaVersion, 1);
  for (const row of spec.commands) {
    assert.ok(help.includes("  " + row.command + "    "));
    assert.ok(
      row.examples.every((x) =>
        x.startsWith("dashbear-literature " + row.command + " "),
      ),
    );
  }
  const records = cli(
    ["normalize", "--input", "-"],
    [{ source: "generic", record: { doi: "10.1234/ex", title: "Example" } }],
  );
  const details = path.join(root, "details.json");
  assert.equal(cli(["audit", "validate", "--input", "-"], records).valid, true);
  assert.equal(
    cli(["export", "--format", "bibtex", "--input", "-"], records).outputCount,
    1,
  );
  assert.equal(
    cli(
      [
        "add",
        "--root",
        root,
        "--metadata-only",
        "--input",
        "-",
        "--out",
        details,
      ],
      records,
    ).summary.added,
    1,
  );
  assert.equal(
    cli(["library", "list", "--library", path.join(root, "literature")]).total,
    1,
  );
  assert.equal(
    cli(["library", "sync", "--root", root, "--dry-run"], undefined, 2).ok,
    false,
  );
  assert.equal(
    cli(
      [
        "add",
        "--doi",
        "10.1234/ex",
        "--metadata-only",
        "--root",
        root,
        "--out",
        details,
      ],
      undefined,
      5,
    ).operationSucceeded,
    true,
  );
  assert.equal(cli(["library", "list"], undefined, 2).ok, false);
});
test("catalog shares reads, checks changed files and respects explicit refresh", async () => {
  const root = await fixture(),
    scope = { scopeId: root, workspaceRoot: root };
  const row = { data: { doi: "10.3001/abc", title: "before" } };
  const res = await ingest(root, [row], {});
  const scan = async (refresh) =>
    libraryAction(scope, "library.catalog", { scopeId: root, refresh });
  const [a, b] = await Promise.all([scan(), scan()]);
  assert.equal(a, b);
  assert.equal(await scan(), a);
  assert.ok(a.entries[0].recordStamp);
  assert.equal((await scan(true)).entries[0].recordStamp, a.entries[0].recordStamp);
  await write(
    path.join(root, res.results[0].directory, "record.json"),
    JSON.stringify({ ...row.data, title: "after" }),
  );
  const updated = (await scan(true)).entries[0];
  assert.equal(updated.name, "after");
  assert.notEqual(updated.recordStamp, a.entries[0].recordStamp);
});

test("concurrent writers, damaged files, material drift and README recovery", async () => {
  const root = await fixture();
  const doi = "10.1000/same";
  const original = await write(path.join(temp, "owned.pdf"), pdf(doi));
  const row = { data: { doi }, file: original };
  const concurrent = await Promise.all([
    ingest(root, [row], { mode: "copy" }),
    ingest(root, [row], { mode: "copy" }),
  ]);
  assert.deepEqual(concurrent.map((r) => r.results[0].status).sort(), [
    "added",
    "reused",
  ]);
  const scan = await catalog(root);
  assert.equal(scan.entries.length, 1);
  const dir = path.join(root, scan.entries[0].directory);
  assert.equal(scan.entries[0].facts.identityStatus, "verified");
  await write(path.join(dir, "paper.pdf"), pdf(doi, "changed"));
  assert.equal(
    (await catalog(root, true, true)).entries[0].facts.identityStatus,
    "unverified",
  );
  const broken = await write(path.join(temp, "broken.pdf"), "incomplete");
  const damaged = await ingest(
    root,
    [{ file: broken, data: {} }, { data: { title: "still imported" } }],
    {},
  );
  assert.equal(damaged.summary.failed, 1);
  assert.equal(damaged.summary.added, 1);
  const index = path.join(root, "literature", "README.md");
  await write(index, "# User notes\n\npreserve-this\n");
  await group(root, "empty");
  assert.match(await fs.readFile(index, "utf8"), /preserve-this/);
  await fs.rename(index, index + ".saved");
  await fs.mkdir(index);
  const result = await ingest(root, [{ data: { doi: "10.1234/another" } }], {});
  assert.equal(result.warnings.length, 1);
  assert.equal(result.summary.added, 1);
  assert.equal((await catalog(root)).entries.length, 3);
});

test("folder tree survives groups.json, external moves, same-name branches and empty groups", async () => {
  const root = await fixture();
  const papers = path.join(root, "literature", "papers");
  const parent = await group(root, "Systems");
  await write(path.join(papers, "Systems", "Memory", "Shared", "one", "record.json"), '{"title":"Example"}');
  await write(path.join(papers, "Other", "Shared", "two", "paper.pdf"), pdf("two"));
  await fs.mkdir(path.join(papers, "Empty"));
  const before = await catalog(root);
  assert.equal(before.entries.length, 2);
  assert.equal(before.collections.find((g) => g.name === "Empty").keys.length, 0);
  assert.deepEqual(
    selectGroups(before, [parent]).map((p) => p.key),
    ["one"],
  );
  assert.equal(selectGroups(await catalog(root, false), [parent]).length, 0);
  assert.throws(() => selectGroups(before, ["Shared"]), /同名/);
  const child = before.collections.find((g) => g.folder === "Systems/Memory/Shared");
  assert.deepEqual(
    selectGroups(before, [child.folder]).map((p) => p.key),
    ["one"],
  );
  await mutateGroup(root, { action: "rename", id: parent, name: "Hardware" });
  await fs.rename(path.join(papers, "Hardware/Memory/Shared/one"), path.join(papers, "Other/Shared/one"));
  await fs.mkdir(path.join(papers, "Systems"));
  const after = await catalog(root);
  assert.equal(selectGroups(after, [parent]).length, 0);
  assert.equal(selectGroups(after, ["Other/Shared"]).length, 2);
  assert.equal(after.collections.find((g) => g.id === child.id).folder, "Hardware/Memory/Shared");
});

test("loose PDFs are visible without writes; preparing one isolates reports and preserves original bytes", async () => {
  const root = await fixture(),
    folder = path.join(root, "literature/papers");
  const file = await write(path.join(folder, "散放 论文.PDF"), pdf("loose"));
  const nested = await write(path.join(folder, "A/B/散放 论文.pdf"), pdf("other"));
  const scan = await catalog(root, true, true);
  assert.equal(scan.counts.withPdf, 2);
  assert.equal(scan.issues.length, 0);
  assert.equal(new Set(scan.entries.map((p) => p.key)).size, 2);
  assert.deepEqual((await fs.readdir(folder)).sort(), ["A", "散放 论文.PDF"]);
  const p = scan.entries.find((e) => !e.group);
  assert.equal(p.name, "散放 论文");
  assert.ok(p.facts.sha256);
  await assert.rejects(recordAt(root, p), /prepare/);
  const invoke = (pdfPath) =>
    libraryAction({ workspaceRoot: root, scopeId: root }, "library.prepare", {
      scopeId: root,
      key: p.key,
      pdfPath,
    });
  await assert.rejects(invoke("stale.pdf"), /变化/);
  const ready = await invoke(p.directory + "/" + p.looseFile);
  assert.equal(ready.organized, true);
  const dir = path.join(root, ready.directory);
  assert.deepEqual(await fs.readFile(path.join(dir, "paper.pdf")), pdf("loose"));
  assert.deepEqual(await fs.readFile(nested), pdf("other"));
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
  await write(path.join(dir, "report-human.md"), "human");
  assert.equal(cli(["library", "prepare", p.key, "--root", root]).organized, false);
  const listed = cli(["library", "list", "--root", root]).entries.find((e) => e.looseFile);
  assert.equal(listed.pdfPath, "literature/papers/A/B/散放 论文.pdf");
  assert.equal(cli(["library", "prepare", listed.key, "--root", root]).organized, true);
  assert.equal((await catalog(root)).entries.length, 2);
  assert.equal(await fs.readFile(path.join(dir, "report-human.md"), "utf8"), "human");
});

test("physical ingest, relocate, delete and rollback preserve records and notes", async () => {
  const root = await fixture();
  const parent = await group(root, "Parent");
  const target = await group(root, "Child", { parent });
  const rows = ["One", "Two"].map((title) => ({ data: { title, doi: "10.1234/" + title } }));
  const ingested = await ingest(root, rows, { groups: [target, parent] });
  assert.equal(ingested.summary.added, 2);
  const [a, b] = ingested.results.map((r) => r.key);
  const papers = path.join(root, "literature/papers");
  const from = path.join(papers, "Parent", "Child");
  assert.equal(path.join(root, ingested.results[0].directory), path.join(from, a));
  await write(path.join(from, a, "report-human.md"), "keep");
  const dest = await group(root, "Target");
  await write(path.join(papers, "Target", b), "conflict");
  const move = () => mutateGroup(root, { action: "relocate", id: dest, keys: [a, b] });
  await assert.rejects(move(), /未覆盖/);
  assert.equal(await fs.readFile(path.join(from, a, "report-human.md"), "utf8"), "keep");
  assert.equal(await fs.readFile(path.join(papers, "Target", b), "utf8"), "conflict");
  await fs.unlink(path.join(papers, "Target", b));
  await move();
  assert.equal(selectGroups(await catalog(root), [target]).length, 0);
  await mutateGroup(root, { action: "delete", id: dest });
  assert.equal(await fs.readFile(path.join(papers, a, "report-human.md"), "utf8"), "keep");
  await assert.rejects(group(root, "../escape"), /无效目录/);
  const nested = await ingest(root, [{ data: { title: "Nested", doi: "10.1234/new" } }], { folder: "A/B/C", createGroup: true });
  assert.equal((await catalog(root)).entries.find((e) => e.key === nested.results[0].key).group, "A/B/C");
});

test("selected export preserves order, deduplicates keys and warns on incomplete data", async () => {
  const root = await fixture();
  const papers = path.join(root, "literature/papers");
  await write(
    path.join(papers, "a/record.json"),
    JSON.stringify({
      title: "Sample",
      authors: ["Mary Lane"],
      year: 2024,
      venue: "Test",
      doi: "10.1234/test",
      pmid: "12345",
    }),
  );
  await write(path.join(papers, "b.pdf"), pdf("test"));
  await write(path.join(papers, "exclude.pdf"), pdf("exclude"));
  const run = (format, keys = ["b", "a", "a"]) =>
    libraryAction({ workspaceRoot: root, scopeId: root }, "library.export", { scopeId: root, format, keys });
  for (const format of ["ris", "bibtex", "nbib", "enw", "gb7714", "apa", "ieee"]) {
    const r = await run(format);
    assert.equal(r.count, 2);
    assert.equal(r.incomplete, 1);
    assert.match(r.content, /Sample/);
    assert.doesNotMatch(r.content, /exclude|MISSING_/);
    assert.match(r.content, /Lane|LANE/);
    assert.equal(r.content.match(/Sample/g).length, 1);
  }
  assert.match((await run("gb7714")).content, /^\[1\] b\.\n\[2\] LANE M\. Sample\[J\]/);
  await assert.rejects(run("ris", ["missing"]), /核对/);
  await assert.rejects(run("ris", []));
  await assert.rejects(run("invalid"));
  assert.deepEqual((await fs.readdir(papers)).sort(), ["a", "b.pdf", "exclude.pdf"]);
});

test("legacy groups coexist with disk discovery and a reused path gets a distinct ID", async () => {
  const root = await fixture(),
    lib = path.join(root, "literature"),
    papers = path.join(lib, "papers");
  await write(
    path.join(lib, "groups.json"),
    JSON.stringify({
      schemaVersion: 1,
      groups: [{ kind: "manual", id: "legacy", name: "Old", members: ["first"] }],
    }),
  );
  await write(path.join(papers, "first/record.json"), '{"title":"First"}');
  await write(path.join(papers, "New/second/record.json"), '{"title":"Second"}');
  await write(path.join(papers, "New/second/original.PDF"), pdf("s"));
  const scan = await catalog(root);
  const discovered = scan.collections.find((g) => g.folder === "New");
  assert.equal(scan.entries.find((p) => p.key === "second").pdfFile, "original.PDF");
  assert.equal(scan.counts.withPdf, 1);
  assert.equal(selectGroups(scan, ["legacy"]).length, 1);
  await mutateGroup(root, { action: "rename", id: discovered.id, name: "Renamed" });
  await fs.mkdir(path.join(papers, "New"));
  const after = await catalog(root);
  assert.equal(selectGroups(after, ["New"]).length, 0);
  assert.equal(selectGroups(after, [discovered.id]).length, 1);
  const batch = await ingest(
    root,
    ["One", "Two"].map((title) => ({ data: { title, doi: "10.1234/" + title } })),
    { groups: ["legacy"] },
  );
  assert.equal(batch.summary.added, 2);
  for (const row of batch.results) assert.equal(path.basename(path.dirname(row.directory)), "Old");
});

test("分诊只替换 reading，跨命令与智能组共用缺口，旧记录零迁移", async () => {
  const root = await fixture();
  const papers = path.join(root, "literature", "papers");
  const legacy = { title: "Legacy", evidence: { paperIdentityStatus: "verified" }, custom: { a: 1 } };
  const raw = JSON.stringify(legacy);
  const file = key => path.join(papers, key, "record.json");
  const cmd = (...args) => cli([...args, "--root", root]);
  for (const key of ["a", "b", "c", "d"]) {
    await write(file(key), raw);
    await write(path.join(papers, key, "paper.pdf"), pdf(key));
  }
  const notes = await write(path.join(papers, "a", "report-human.md"), "人写的");
  const initial = cmd("library", "check");
  assert.equal(initial.next.untriaged.count, 4);
  const scoped = cmd("library", "list", "--triage", "untriaged", "--limit", "1");
  assert.equal(scoped.entries.length, 1);
  assert.equal(scoped.next.untriaged.count, 4);
  assert.equal(scoped.next.untriaged.command.match(/--triage/g).length, 1);
  assert.ok(initial.entries.every(p => !p.issues.length && p.attention.triage === "untriaged"));
  assert.equal(await fs.readFile(file("a"), "utf8"), raw);
  assert.match(cmd("group", "list").next, /group add/);
  const triageArgs = ["library", "triage", "--root", root];
  cli([...triageArgs, "--key", "a", "--key", "missing", "--depth", "skim"], undefined, 2);
  cli([...triageArgs, "a", "--depth", "untriaged"], undefined, 2);
  const contract = cli(["schema", "library", "triage"]);
  const help = cli(["library", "triage", "--help"]);
  const row = help.catalog.commands.find(c => c.command === "library triage");
  assert.deepEqual(row.contract.input, contract.input);
  assert.deepEqual(contract.input.items.required, ["key", "depth"]);
  assert.equal(contract.from.minItems, 1);
  assert.equal(contract.rules.uniqueBy, "key");
  assert.match(help.help, /非空 JSON 数组/);
  assert.deepEqual(row.flags.filter(f => f.requiredWhen).map(f => f.name), ["--key", "--depth", "--from"]);
  for (const args of [["a"], ["--depth","core"], ["a","--key","a","--depth","core"],
    ["a","--from","-"], ["--key","a","--from","-"], ["a","--depth","core","--library",papers]])
    cli([...triageArgs, ...args], ["a"], 2);
  for (const batch of [[], {}, ["a"], [{ depth:"core" }], [{key:"a",depth:"core",extra:true}],
    [{key:"a",depth:"core"},{key:"a",depth:"skim"}]])
    cli([...triageArgs, "--from", "-"], batch, 2);
  assert.equal(await fs.readFile(file("a"), "utf8"), raw);
  cmd("library", "triage", "a", "--depth", "core", "--run", "run-1");
  const { reading, readingHistory, ...rest } = JSON.parse(await fs.readFile(file("a"), "utf8"));
  assert.deepEqual(rest, legacy);
  assert.equal(reading.decidedInRun, "run-1");
  assert.equal(new Date(reading.decidedAt).toISOString(), reading.decidedAt);
  assert.deepEqual(readingHistory, [reading]);
  assert.equal(await fs.readFile(notes, "utf8"), "人写的");
  assert.deepEqual(await fs.readFile(path.join(papers, "a", "paper.pdf")), pdf("a"));
  assert.deepEqual((await fs.readdir(path.join(papers, "a"))).sort(), ["README.md", "paper.pdf", "record.json", "report-human.md"]);
  assert.equal(cmd("library", "triage", "--key", "b", "--key", "c", "--depth", "skim", "--note", "综述").updated, 2);
  const batch = await write(path.join(root, "batch.json"), JSON.stringify([
    { key: "c", depth: "excluded", note: "不同任务" }, { key: "d", depth: "skim" },
  ]));
  assert.equal(cmd("library", "triage", "--from", batch).updated, 2);
  assert.equal(JSON.parse(await fs.readFile(file("c"), "utf8")).reading.note, "不同任务");
  const again = cli(["library","triage","--library",path.join(root,"literature"),
    "--from","-","--depth","skim"], ["b",{key:"c",depth:"excluded",note:"偏题"}]);
  assert.equal(again.results[0].reading.note, undefined);
  assert.equal(again.results[1].reading.depth, "excluded");
  cmd("library","triage","b","--depth","skim","--note","综述");
  const scan = cmd("corpus");
  assert.deepEqual(scan.next.corePending.keys, ["a"]);
  assert.equal(scan.entries.find(p => p.key === "b").reading.note, "综述");
  assert.equal(scan.entries.find(p => p.key === "d").attention.locatorMissing, true);
  assert.equal(cmd("library", "list", "--triage", "excluded").entries[0].key, "c");
  assert.equal(cmd("library", "list", "--core-pending").total, 1);
  const checked = cmd("library", "check");
  assert.deepEqual(checked.entries.find(p => p.key === "a").issues, ["corePending"]);
  assert.deepEqual(checked.entries.find(p => p.key === "d").issues, ["locatorMissing"]);
  const ordinary = await group(root, "只是分组");
  await mutateGroup(root, { action: "add", id: ordinary, keys: ["b"] });
  assert.equal((await catalog(root)).entries.find(p => p.key === "b").reading.depth, "skim");
  const id = await group(root, "核心待精读", { all: [{ reading: "core", hasAiReport: false }] });
  assert.deepEqual(selectGroups(await catalog(root), [id]).map(p => p.key), ["a"]);
  await write(path.join(papers, "a", "report-ai.md"), "已有报告");
  assert.equal(selectGroups(await catalog(root), [id]).length, 0);
  for (const args of [["library", "check"], ["library", "list"], ["corpus"]])
    assert.equal("next" in cmd(...args), false);
});

test("attention 以扫描事实为准，提示只列前 20 个 key，不混淆故障与空结果", async () => {
  const { attention, readDecision } = await import("../src/core/attention.ts");
  const { readingNext, sourceNext } = await import("../src/application/next.ts");
  const base = { files: { pdf: false, aiReport: false }, facts: {}, summary: " " };
  assert.equal(readDecision({ depth: "core" }), undefined);
  assert.equal(attention({ ...base, files: { aiReport: true } }).triage, "untriaged");
  assert.equal(attention({ ...base, reading: { depth: "core" } }).corePending, true);
  assert.equal(attention({ ...base, reading: { depth: "excluded", note: "  " } }).locatorMissing, true);
  assert.equal(attention({ ...base, summary: "背景", reading: { depth: "skim" } }).locatorMissing, false);
  assert.equal(attention(base).downloadGap, true);
  assert.equal(attention(base).qaPending, false);
  assert.equal(attention({ ...base, reference: true }).downloadGap, false);
  assert.equal(attention({ ...base, facts: { reviewCandidate: "candidate" } }).qaPending, true);
  const rows = Array.from({ length: 23 }, (_, i) => ({ ...base, key: String(i), files: { pdf: true } }));
  const { next } = readingNext(rows, "test space");
  for (const key of ["untriaged", "qaPending"]) {
    assert.equal(next[key].count, 23);
    assert.deepEqual(next[key].keys, rows.slice(0, 20).map(r => r.key));
    assert.match(next[key].command, /library list --root 'test space'/);
  }
  assert.deepEqual(sourceNext([{ outcome: "empty" }]), {});
  for (const outcome of ["timeout", "rate_limited", "unavailable"])
    assert.match(sourceNext([{ outcome: "succeeded" }, { outcome }]).next, /换源.*--out/);
});

test("attach 按原书目核验，引用升级保留前像，拒绝错配与覆盖", async () => {
  const root = await fixture(), doi = "10.1234/wave2";
  const source = await write(path.join(root, "good.pdf"), pdf(doi));
  const other = await write(path.join(root, "other.pdf"), pdf("10.1234/other"));
  const dir = path.join(root, "literature/papers/k");
  const raw = JSON.stringify({ doi, extra: 123 });
  await write(path.join(dir, "record.json"), raw);
  const args = ["library", "attach", "k", "--root", root, "--from"];
  cli([...args, other], undefined, 2);
  assert.deepEqual(await fs.readdir(dir), ["record.json"]);
  assert.equal(await fs.readFile(path.join(dir, "record.json"), "utf8"), raw);
  assert.equal(cli([...args, source]).materialState, "managed");
  cli([...args, source], undefined, 2);
  cli([...args, other], undefined, 2);
  assert.deepEqual(await fs.readFile(path.join(dir, "paper.pdf")), pdf(doi));
  const saved = JSON.parse(await fs.readFile(path.join(dir, "record.json"), "utf8"));
  assert.equal(saved.extra, 123);
  assert.equal(saved.evidence.paperIdentityStatus, "verified");
  const ext = await fixture();
  const r = await ingest(ext, [{ data: { doi }, file: source }], {});
  const key = r.results[0].key;
  const previous = (await recordAt(ext, (await catalog(ext)).entries[0])).record.material;
  cli(["library", "attach", key, "--root", ext, "--from", source]);
  assert.deepEqual((await recordAt(ext, (await catalog(ext)).entries[0])).record.evidence.history, [previous]);
});

test("显式建组、目录别名与锁内选择，附加普通组不搬正文", async () => {
  const root = await fixture();
  const run = (...args) => cli([...args, "--root", root]);
  const args = ["add", "--metadata-only", "--title", "ABC alpha", "--group", "父组/甲", "--round", "2"];
  cli([...args, "--root", root], undefined, 4);
  await assert.rejects(fs.access(path.join(root, "literature/groups.json")));
  const a = run(...args, "--create-group").results[0];
  const b = run("add", "--metadata-only", "--title", "ABC beta", "--round", "2").results[0];
  const c = run("add", "--metadata-only", "--title", "ABC gamma", "--round", "3").results[0];
  const d = run("add", "--metadata-only", "--title", "delta", "--round", "2").results[0];
  const e = run("add", "--metadata-only", "--title", "EPS", "--folder", "父组/乙", "--create-group").results[0];
  const stored = JSON.parse(await fs.readFile(path.join(root, "literature/groups.json"), "utf8"));
  assert.ok(stored.groups.some(g => g.folder === "父组/乙"));
  assert.deepEqual(run("group", "add", "父组/乙", "--ungrouped", "--round", "2", "--query", "abc").selected, [b.key]);
  const file = await write(path.join(root, "keys.json"), JSON.stringify([a.key, c.key]));
  assert.equal(run("group", "add", "父组/乙", "--from", file).selected.length, 2);
  const scan = await catalog(root);
  assert.equal(scan.entries.find(p => p.key === a.key).group, "父组/甲");
  assert.deepEqual(scan.ungrouped, [d.key]);
  assert.equal(selectGroups(scan, ["父组/乙"]).length, 4);
  assert.ok(e.key);
  cli(["group", "add", "父组/乙", "--root", root], undefined, 2);
  assert.deepEqual((await catalog(root)).ungrouped, [d.key]);
});

test("Gap 六类及回执规范化字段与溯源", async () => {
  const { deriveGap } = await import("../src/domain/literature-gap.ts");
  const cases = [
    [{ outcome: "rate_limited", errorCategory: "daily_budget_exhausted" }, "quota_exhausted_today", false],
    [{ outcome: "rate_limited" }, "rate_limited_retryable", true],
    [{ outcome: "timeout" }, "source_unavailable", true],
    [{ failureKind: "VerificationRequired" }, "paywall_manual", false],
    [{ paperIdentityStatus: "mismatch" }, "qa_mismatch", false],
    [{ publicationType: "Patent" }, "non_standard_source_patent", false],
  ];
  for (const [e, kind, retryable] of cases) {
    const gap = deriveGap(e);
    assert.equal(gap.kind, kind);
    assert.equal(gap.retryable, retryable);
    assert.ok(gap.reason && gap.nextAction && Array.isArray(gap.alternatives));
  }
  assert.equal(deriveGap({ outcome: "empty" }), null);
  const item = { source: "generic", record: { title: "Example" }, downloadEvidence: {
    downloadStatus: "failed", errorMessage: "slow", errorCategory: "http_429", retryAfter: "120",
  }};
  const record = cli(["normalize", "--input", "-"], [item]).records[0];
  for (const [field, value] of Object.entries({ download_error: "slow", download_error_code: "http_429",
    retry_after: "120", full_text_status: "failed" })) {
    assert.equal(record[field], value);
    assert.equal(record.field_sources[field][0].evidence_type, "download_response");
  }
});

test("批量导出缺口不限首屏，注释仅修改白名单，未尝试不伪造故障", async () => {
  const root = await fixture(), dir = path.join(root, "literature/papers");
  const evidence = { manifest: { failureKind: "VerificationRequired" } };
  for (let n = 0; n < 21; n++)
    await write(path.join(dir, String(n), "record.json"), JSON.stringify({ doi: "10.1234/" + n, evidence }));
  const file = path.join(root, "gaps.json");
  cli(["library", "list", "--root", root, "--pending-downloads", "--out", file]);
  const list = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(list.entries.length, 21);
  assert.equal(list.entries[0].gap.kind, "paywall_manual");
  assert.ok(list.entries[0].gap.alternatives[0].url.startsWith("https://"));
  const args = ["library", "annotate", "0", "--root", root];
  cli([...args, "--doi", "10.1234/change"], undefined, 2);
  cli([...args, "--category", "unknown"], undefined, 2);
  cli([...args, "--summary", "说明", "--keywords", "alpha,beta", "--category", "baseline"]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir, "0/record.json"), "utf8")), {
    doi: "10.1234/0", evidence, summary: "说明", category: "baseline", keywords: ["alpha", "beta"],
  });
  assert.equal(cli(["library", "check", "--root", root]).entries[0].gap.kind, "paywall_manual");
});

test("低层下载在核验前不发布，错配不留 PDF，限流保留 Retry-After", async () => {
  const { downloadLiteraturePdf } = await import("../src/core/literature-download.ts");
  const root = await fixture(), outputPath = path.join(root, "paper.pdf");
  const doi = "10.1234/right";
  const command = { url: "https://example.org/article.pdf", outputPath, expect: { doi }, engine: "http" };
  const get = (body, status = 200) => downloadLiteraturePdf(command, {
    fetchFn: async () => new Response(body, { status, headers: { "retry-after": "40" } }),
  });
  const mismatch = await get(pdf("10.1234/wrong"));
  assert.equal(mismatch.path, null);
  assert.equal(mismatch.manifest.errorCategory, "identity_mismatch");
  assert.deepEqual(await fs.readdir(root), []);
  const limited = await get("Too many requests", 429);
  assert.equal(limited.manifest.errorCategory, "http_429");
  assert.equal(limited.manifest.retryAfter, "40");
  const ok = await get(pdf(doi));
  assert.equal(ok.path, outputPath);
  assert.equal(ok.identityCheck.pdfPath, outputPath);
  assert.equal((await get(pdf("10.1234/wrong"))).path, null);
  assert.deepEqual(await fs.readFile(outputPath), pdf(doi));
});

test("绑定遇原文漂移时撤销本次链接，保留原件和并发编辑", async () => {
  const { bindMaterial } = await import("../src/library/material.ts");
  const root = await fixture(), doi = "10.1234/protected";
  const dir = path.join(root, "literature/papers/one");
  const file = await write(path.join(root, "original.pdf"), pdf(doi));
  await write(path.join(dir, "record.json"), JSON.stringify({ doi }));
  const entry = (await catalog(root)).entries[0];
  const before = await recordAt(root, entry);
  const changed = JSON.stringify({ doi, summary: "并发编辑" });
  await write(before.target, changed);
  await assert.rejects(bindMaterial({ root, dir, entry, before, file, mode: "attach",
    record: { ...before.record } }), /文件已变化/);
  assert.equal(await fs.readFile(before.target, "utf8"), changed);
  assert.deepEqual(await fs.readdir(dir), ["record.json"]);
  assert.deepEqual(await fs.readFile(file), pdf(doi));
});

test("导入目录组需明确授权，预览不写入，重复归组保留首组", async () => {
  const root = await fixture();
  const input = await write(path.join(root, "items.json"), JSON.stringify([
    { title: "One" }, { title: "Two" },
  ]));
  const args = ["import", "--root", root, "--from", input, "--folder", "Parent/Child"];
  cli(args, undefined, 4);
  cli([...args, "--create-group", "--dry-run"]);
  await assert.rejects(fs.access(path.join(root, "literature/groups.json")));
  const items = cli([...args, "--create-group", "--group", "Other"]);
  assert.equal(items.summary.added, 2);
  const scan = await catalog(root);
  assert.equal(selectGroups(scan, ["Parent/Child", "Other"], true).length, 2);
  assert.ok(scan.entries.every(e => e.group === "Parent/Child" && e.gap === null));
  const old = await fs.readFile(path.join(root, "literature/groups.json"), "utf8");
  cli([...args, "--group", "../bad", "--create-group"], undefined, 4);
  assert.equal(await fs.readFile(path.join(root, "literature/groups.json"), "utf8"), old);
});

test("待下载条目反映限流原始回执，补齐后不再提示历史失败", async () => {
  const root = await fixture(), doi = "10.1234/throttle";
  const result = await ingest(root, [{ data: { doi } }], { online: true, engine: "http" }, {
    fetchFn: async () => new Response("retry later", { status: 429, headers: { "Retry-After": "90" } }),
  });
  assert.equal(result.results[0].gap.kind, "rate_limited_retryable");
  const [pending] = (await catalog(root)).entries;
  assert.equal(pending.gap.retryAfter, "90");
  assert.equal(pending.materialState, "none");
  const original = await write(path.join(root, "verified.pdf"), pdf(doi));
  cli(["library", "attach", pending.key, "--from", original, "--root", root]);
  const [bound] = (await catalog(root)).entries;
  assert.equal(bound.gap, null);
  assert.equal(bound.materialState, "managed");
  assert.equal((await recordAt(root, bound)).record.evidence.manifest.httpStatus, 429);
});
