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
  const dir = path.join(root, batch.results[0].directory);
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
  assert.equal(await fs.readFile(human, "utf8"), "only human");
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
  const [entry] = (await catalog(root)).entries;
  assert.ok(entry.reference);
  const { record } = await recordAt(root, entry);
  assert.ok(!JSON.stringify(record).includes(JSON.stringify(dir).slice(1, -1)));
  assert.equal(await resolveReference(record.material), file);
  const moved = path.join(dir, "renamed.pdf");
  await fs.rename(file, moved);
  await assert.rejects(resolveReference(record.material));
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
  assert.equal(pending.facts.reviewCandidate, path.relative(root, bad.results[0].candidate));
  assert.deepEqual(await fs.readFile(bad.results[0].candidate), pdf(doi));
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
  const bootstrap = (await guide({ category: "bootstrap" })).structuredContent.philosophy;
  assert.match(bootstrap, /dashbear-literature add/);
  assert.match(bootstrap, /library list --root W --pending-downloads/);
  const root = await fixture();
  const server = await startLiteratureStandaloneServer({
    port: 0,
    configPath: path.join(temp, "server.json"),
    defaultWorkspace: root,
  });
  try {
    assert.equal((await fetch(server.endpoint)).status, 404);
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
  await write(
    path.join(root, res.results[0].directory, "record.json"),
    JSON.stringify({ ...row.data, title: "after" }),
  );
  assert.equal((await scan(true)).entries[0].name, "after");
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
