import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDashBearPlugin } from "../src/dashbear-entry.ts";
import { LITERATURE_MANIFEST } from "../src/manifest.ts";
import { scanLiteratureCorpus } from "../src/core/literature-corpus.ts";
import { triage } from "../src/library/catalog.ts";
import { handleLiteratureBridgeAction } from "../src/bridge/actions.ts";
import {
  buildPaperPageContext, buildBriefingPageContext, literatureObjectLink, resolveLiteratureOpenObject,
} from "../src/ui/page-context.ts";
import { scanLiteratureBriefings } from "../src/core/literature-briefings.ts";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "dashlit-ws-"));
after(async () => {
  await fs.rm(temp, { recursive: true, force: true });
});

async function fixture() {
  return fs.mkdtemp(path.join(temp, "ws-"));
}

async function write(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  return file;
}

const PDF_BYTES = "%PDF-1.7\n% minimal\n%%EOF\n";

test("copied links, existing links and previews resolve the same material in both modes", async () => {
  const root = await fixture();
  const scope = { scopeId: "test", workspaceRoot: root, displayName: "test" };
  const dir = "literature/papers/group/example";
  const briefing = "literature/briefings/roadmap/index.md";
  const pdf = dir + "/paper.pdf", ai = dir + "/report-ai.md", human = dir + "/report-human.md";
  for (const file of [pdf, ai, human, briefing, "literature/papers/other/paper.pdf"]) {
    await write(path.join(root, file), file.endsWith(".pdf") ? PDF_BYTES : "# Example");
  }
  const { entries } = await scanLiteratureCorpus(root);
  const { entries: briefs } = await scanLiteratureBriefings(root);
  const paper = entries.find(item => item.key === "example");
  const copy = context => {
    const url = new URL(literatureObjectLink(context, 7));
    const [, , kind, encoded] = url.pathname.split("/");
    return { kind, key: decodeURIComponent(encoded), path: url.searchParams.get("path"),
      ...(url.searchParams.has("page") ? { page: Number(url.searchParams.get("page")) } : {}) };
  };
  const preview = async (request, mode) =>
    (await handleLiteratureBridgeAction(scope, "object.preview", request, mode)).preview;
  for (const [docTab, file, kind] of [["pdf", pdf, "paper"], ["ai", ai, "material"], ["human", human, "material"]]) {
    const request = copy(buildPaperPageContext(paper, {}, { docTab }));
    assert.deepEqual(request, { kind, key: "example", path: file, ...(docTab === "pdf" ? { page: 7 } : {}) });
    assert.equal(resolveLiteratureOpenObject(request, entries, briefs).docTab, docTab);
    for (const mode of ["embedded", "standalone"]) {
      const result = await preview(request, mode);
      assert.equal(result.path, file);
      assert.equal(result.page, request.page);
    }
  }
  const briefLink = copy(buildBriefingPageContext(briefs[0]));
  assert.deepEqual(briefLink, { kind: "briefing", key: "roadmap", path: briefing });
  for (const request of [briefLink, { kind: "briefing", key: "roadmap.md" },
    { kind: "briefing", key: "literature:briefing:roadmap" }]) {
    assert.equal(resolveLiteratureOpenObject(request, entries, briefs).slug, "roadmap");
    assert.equal((await preview(request)).path, briefing);
  }
  for (const [request, tab, file] of [
    [{ kind: "material", key: "example" }, "ai", ai],
    [{ kind: "paper", key: "literature:paper:example", path: human }, "human", human],
    [{ kind: "paper", key: "literature:paper:example", page: 4 }, "pdf", pdf],
  ]) {
    assert.equal(resolveLiteratureOpenObject(request, entries, briefs).docTab, tab);
    assert.equal((await preview(request)).path, file);
  }
  for (const request of [
    { kind: "paper", key: "other", path: pdf }, { kind: "material", key: "other", path: ai },
    { kind: "briefing", key: "roadmap", path: human }, { kind: "paper", key: "example", path: briefing },
    { kind: "material", key: "example", path: ai, page: 2 }, { kind: "paper", key: "example", path: "reports/a.md" },
    { kind: "paper", key: "example", path: dir + "/missing.pdf" },
  ]) {
    assert.equal(resolveLiteratureOpenObject(request, entries, briefs), null);
    assert.equal(await preview(request), null);
  }
  for (const action of ["object.workspace", "object.asset"]) {
    assert.equal(await handleLiteratureBridgeAction(scope, action, { kind: "paper", key: "other", path: pdf }), null);
  }
  await write(path.join(root, "literature/papers/duplicate/example/paper.pdf"), PDF_BYTES);
  const scan = await scanLiteratureCorpus(root);
  const duplicate = { kind: "paper", key: "example" };
  assert.equal(resolveLiteratureOpenObject(duplicate, scan.entries, briefs, scan.issues), null);
  assert.equal(await preview(duplicate), null);
});

test("manifest declares artifactWorkspace protocol", async () => {
  const raw = JSON.parse(await fs.readFile(path.resolve("dashbear-plugin.json"), "utf8"));
  assert.deepEqual(raw.artifactWorkspace, {
    action: "object.workspace",
    listAction: "object.workspaces",
    assetAction: "object.asset",
  });
  assert.deepEqual(LITERATURE_MANIFEST.artifactWorkspace, raw.artifactWorkspace);
  const plugin = createDashBearPlugin();
  assert.deepEqual(plugin.manifest.artifactWorkspace, raw.artifactWorkspace);
});

test("corpus scan recognizes README.md and workspace subdirs without false loose PDFs or warnings", async () => {
  const root = await fixture();
  const paperDir = path.join(root, "literature/papers/net/arxiv-2501.00001");
  await write(path.join(paperDir, "paper.pdf"), PDF_BYTES);
  await write(
    path.join(paperDir, "record.json"),
    JSON.stringify({
      title: "Fast Packet Filter",
      venue: "NSDI",
      year: 2025,
      summary: "Low-latency packet filter design",
      linkedRuns: [{ runId: "run_001", note: "benchmarked baseline" }],
    }),
  );
  await write(path.join(paperDir, "README.md"), "# Fast Packet Filter\n\nCustom user rationale.\n");
  await write(path.join(paperDir, "extracts/table1.md"), "| cfg | pps |");
  await write(path.join(paperDir, "extracts/cached.pdf"), PDF_BYTES);
  await write(path.join(paperDir, "evidence/quotes.md"), "p.4 quote");
  await write(path.join(paperDir, "history/report-ai.v1.md"), "# old");
  await write(path.join(paperDir, "tmp/parse.json"), "{}");

  // Paper with ONLY paper.pdf + extracts/ (no record.json, no README.md)
  const pdfOnlyDir = path.join(root, "literature/papers/net/pdf-only");
  await write(path.join(pdfOnlyDir, "paper.pdf"), PDF_BYTES);
  await write(path.join(pdfOnlyDir, "extracts/chunk.pdf"), PDF_BYTES);

  // Legacy paper with only README.md
  const readmeOnlyDir = path.join(root, "literature/papers/readme-only");
  await write(path.join(readmeOnlyDir, "README.md"), "# Readme Only\n");

  const scan = await scanLiteratureCorpus(root);
  const byKey = new Map(scan.entries.map((e) => [e.key, e]));
  assert.equal(scan.entries.length, 3);
  assert.equal(byKey.get("arxiv-2501.00001")?.looseFile, undefined);
  assert.equal(byKey.get("pdf-only")?.looseFile, undefined);
  assert.equal(byKey.get("readme-only")?.looseFile, undefined);
  assert.ok(!scan.entries.some((e) => e.looseFile));
  assert.equal(
    scan.issues.filter((i) => i.key === "arxiv-2501.00001").length,
    0,
  );
});

test("triage appends readingHistory, cold-starts README.md, preserves user prose, and never touches report-human.md", async () => {
  const root = await fixture();
  const paperDir = path.join(root, "literature/papers/sys/doi-10.1000-test1");
  await write(path.join(paperDir, "paper.pdf"), PDF_BYTES);
  await write(
    path.join(paperDir, "record.json"),
    JSON.stringify({
      title: "Kernel Bypass Study",
      venue: "SOSP",
      year: 2024,
      doi: "10.1000/test1",
    }),
  );
  const humanFile = await write(path.join(paperDir, "report-human.md"), "Human sacred note.\n");

  await triage(root, [{ key: "doi-10.1000-test1", depth: "skim", note: "Initial look", run: "run_a" }]);

  let record = JSON.parse(await fs.readFile(path.join(paperDir, "record.json"), "utf8"));
  assert.equal(record.reading.depth, "skim");
  assert.equal(record.readingHistory.length, 1);
  assert.equal(record.readingHistory[0].depth, "skim");
  assert.equal(record.readingHistory[0].note, "Initial look");
  assert.equal(record.readingHistory[0].decidedInRun, "run_a");

  let readme = await fs.readFile(path.join(paperDir, "README.md"), "utf8");
  assert.match(readme, /# Kernel Bypass Study/);
  assert.match(readme, /`skim`/);
  assert.match(readme, /Initial look/);

  // User adds custom prose to README.md
  const withProse = readme + "\n## 课题引用点\n\n第 3 章背景引用。\n";
  await fs.writeFile(path.join(paperDir, "README.md"), withProse, "utf8");

  // Second triage decision
  await triage(root, [{ key: "doi-10.1000-test1", depth: "core", note: "Key baseline" }]);

  record = JSON.parse(await fs.readFile(path.join(paperDir, "record.json"), "utf8"));
  assert.equal(record.reading.depth, "core");
  assert.equal(record.readingHistory.length, 2);
  assert.equal(record.readingHistory[0].depth, "skim");
  assert.equal(record.readingHistory[1].depth, "core");
  assert.equal(record.readingHistory[1].note, "Key baseline");

  readme = await fs.readFile(path.join(paperDir, "README.md"), "utf8");
  assert.match(readme, /## 课题引用点/);
  assert.match(readme, /第 3 章背景引用。/);
  assert.match(readme, /`skim`/);
  assert.match(readme, /`core`/);
  assert.match(readme, /Key baseline/);

  assert.equal(await fs.readFile(humanFile, "utf8"), "Human sacred note.\n");
});

test("object.workspace and object.workspaces handle legacy dirs, path lookup, security, and library show", async () => {
  const root = await fixture();
  const legacyDir = path.join(root, "literature/papers/legacy-paper");
  await write(path.join(legacyDir, "paper.pdf"), PDF_BYTES);
  await write(
    path.join(legacyDir, "record.json"),
    JSON.stringify({
      title: "Legacy Study",
      summary: "Older paper without README",
    }),
  );
  // Make legacy mtime older
  const older = new Date("2025-01-01T00:00:00.000Z");
  await fs.utimes(path.join(legacyDir, "paper.pdf"), older, older);
  await fs.utimes(path.join(legacyDir, "record.json"), older, older);

  const activeDir = path.join(root, "literature/papers/topic-a/active-paper");
  await write(path.join(activeDir, "paper.pdf"), PDF_BYTES);
  await write(
    path.join(activeDir, "record.json"),
    JSON.stringify({
      title: "Active Workspace Paper",
      summary: "SmartNIC offload survey",
      linkedRuns: [{ runId: "run_10" }, { runId: "run_20", note: "citation check" }],
    }),
  );
  await write(path.join(activeDir, "README.md"), "# Active Workspace Paper\n");
  await fs.mkdir(path.join(activeDir, "extracts"), { recursive: true });
  await fs.mkdir(path.join(activeDir, "evidence"), { recursive: true });

  const scope = { scopeId: "test", workspaceRoot: root, displayName: "test" };

  // Legacy paper without README.md works with zero error
  const legacyWs = await handleLiteratureBridgeAction(scope, "object.workspace", {
    key: "legacy-paper",
  });
  assert.equal(legacyWs.pluginId, "literature");
  assert.equal(legacyWs.kind, "paper");
  assert.equal(legacyWs.readmeExists, false);
  assert.equal(legacyWs.relativeDir, "literature/papers/legacy-paper");
  assert.deepEqual(legacyWs.linkedRunIds, []);
  assert.equal(legacyWs.subdirs.every((s) => s.exists === false), true);

  // Active paper looked up by nested file path
  const activeWs = await handleLiteratureBridgeAction(scope, "object.workspace", {
    path: "literature/papers/topic-a/active-paper/evidence/quotes.md",
  });
  assert.equal(activeWs.key, "active-paper");
  assert.equal(activeWs.title, "Active Workspace Paper");
  assert.equal(activeWs.readmeExists, true);
  assert.equal(activeWs.readmePath, "literature/papers/topic-a/active-paper/README.md");
  assert.equal(activeWs.recordPath, "literature/papers/topic-a/active-paper/record.json");
  assert.equal(activeWs.absoluteDir, path.resolve(activeDir));
  assert.deepEqual(activeWs.linkedRunIds, ["run_10", "run_20"]);
  assert.equal(activeWs.recentSummary, "SmartNIC offload survey");
  assert.equal(activeWs.subdirs.find((s) => s.name === "extracts")?.exists, true);
  assert.equal(activeWs.subdirs.find((s) => s.name === "evidence")?.exists, true);
  assert.equal(activeWs.subdirs.find((s) => s.name === "history")?.exists, false);
  assert.equal(activeWs.subdirs.find((s) => s.name === "tmp")?.exists, false);

  // Reject path traversal
  await assert.rejects(
    () =>
      handleLiteratureBridgeAction(scope, "object.workspace", {
        path: "literature/papers/../../secret",
      }),
    /PERMISSION_DENIED|escapes|Invalid/,
  );

  // object.workspaces returns sorted by updatedAt desc and supports query + limit
  const all = await handleLiteratureBridgeAction(scope, "object.workspaces", {});
  assert.equal(all.items.length, 2);
  assert.equal(all.items[0].key, "active-paper");
  assert.equal(all.items[1].key, "legacy-paper");

  const filtered = await handleLiteratureBridgeAction(scope, "object.workspaces", {
    query: "smartnic",
  });
  assert.equal(filtered.items.length, 1);
  assert.equal(filtered.items[0].key, "active-paper");

  const limited = await handleLiteratureBridgeAction(scope, "object.workspaces", {
    limit: 1,
  });
  assert.equal(limited.items.length, 1);
  assert.equal(limited.items[0].key, "active-paper");

  // CLI library show includes workspaceDir, readmePath, readmeExists, extractsExists, evidenceExists
  const cliShow = JSON.parse(
    execFileSync(
      process.execPath,
      ["--import", "tsx", "src/cli/main.ts", "library", "show", "active-paper", "--root", root, "--json"],
      { cwd: path.resolve("."), encoding: "utf8" },
    ),
  );
  assert.equal(cliShow.ok, true);
  assert.equal(cliShow.workspaceDir, "literature/papers/topic-a/active-paper");
  assert.equal(cliShow.readmePath, "literature/papers/topic-a/active-paper/README.md");
  assert.equal(cliShow.readmeExists, true);
  assert.equal(cliShow.extractsExists, true);
  assert.equal(cliShow.evidenceExists, true);
});

test("object.asset returns GB/T 7714 snapshot for English/Chinese papers, supports path lookup, and rejects traversal", async () => {
  const root = await fixture();

  // English paper with >3 authors + DOI + PDF
  const enDir = path.join(root, "literature/papers/net/arxiv-2502.12345");
  await write(path.join(enDir, "paper.pdf"), PDF_BYTES);
  await write(path.join(enDir, "README.md"), "# High-Speed Offload\n");
  await write(
    path.join(enDir, "record.json"),
    JSON.stringify({
      title: "High-Speed Offload on SmartNICs",
      authors: ["Alice Smith", "Bob Jones", "Carol Lee", "David Kim"],
      venue: "SIGCOMM",
      year: 2025,
      doi: "https://doi.org/10.1145/1234567.8901234",
      summary: "Programmable SmartNIC offload architecture.",
    }),
  );

  // Chinese paper with >3 authors, no DOI, no PDF
  const zhDir = path.join(root, "literature/papers/cn/cn-survey-2024");
  await write(
    path.join(zhDir, "record.json"),
    JSON.stringify({
      title: "面向智算网络的拥塞控制综述",
      authors: ["张三", "李四", "王五", "赵六"],
      venue: "计算机学报",
      year: 2024,
      summary: "总结智算网络拥塞控制进展。",
    }),
  );

  const scope = { scopeId: "test", workspaceRoot: root, displayName: "test" };

  // English paper by key
  const enAsset = await handleLiteratureBridgeAction(scope, "object.asset", {
    key: "arxiv-2502.12345",
  });
  assert.equal(enAsset.uri, "dashbear://plugin/literature/paper/arxiv-2502.12345");
  assert.equal(enAsset.pluginId, "literature");
  assert.equal(enAsset.kind, "paper");
  assert.equal(enAsset.key, "arxiv-2502.12345");
  assert.equal(enAsset.title, "High-Speed Offload on SmartNICs");
  assert.equal(enAsset.workspaceDir, "literature/papers/net/arxiv-2502.12345");
  assert.equal(enAsset.readmePath, "literature/papers/net/arxiv-2502.12345/README.md");
  assert.match(enAsset.revisionSha256, /^[a-f0-9]{64}$/);
  assert.ok(enAsset.updatedAt);
  assert.deepEqual(enAsset.citation.authors, ["Alice Smith", "Bob Jones", "Carol Lee", "David Kim"]);
  assert.equal(enAsset.citation.year, 2025);
  assert.equal(enAsset.citation.venue, "SIGCOMM");
  assert.equal(enAsset.citation.doi, "10.1145/1234567.8901234");
  assert.equal(enAsset.citation.pdfPath, "literature/papers/net/arxiv-2502.12345/paper.pdf");
  assert.equal(enAsset.citation.summary, "Programmable SmartNIC offload architecture.");
  assert.equal(
    enAsset.citation.formattedGb7714,
    "Alice Smith, Bob Jones, Carol Lee, et al. High-Speed Offload on SmartNICs[J]. SIGCOMM, 2025. DOI:10.1145/1234567.8901234",
  );

  // Reverse lookup by nested file path yields identical revision hash
  const enByPath = await handleLiteratureBridgeAction(scope, "object.asset", {
    path: "literature/papers/net/arxiv-2502.12345/evidence/quotes.md",
  });
  assert.equal(enByPath.key, "arxiv-2502.12345");
  assert.equal(enByPath.revisionSha256, enAsset.revisionSha256);

  // Chinese paper formatting + graceful degradation without DOI / PDF
  const zhAsset = await handleLiteratureBridgeAction(scope, "object.asset", {
    kind: "paper",
    key: "cn-survey-2024",
  });
  assert.equal(
    zhAsset.citation.formattedGb7714,
    "张三, 李四, 王五, 等. 面向智算网络的拥塞控制综述[J]. 计算机学报, 2024.",
  );
  assert.equal(zhAsset.citation.doi, undefined);
  assert.equal(zhAsset.citation.pdfPath, undefined);
  assert.match(zhAsset.revisionSha256, /^[a-f0-9]{64}$/);

  // Updating summary changes revisionSha256 deterministically
  await write(
    path.join(zhDir, "record.json"),
    JSON.stringify({
      title: "面向智算网络的拥塞控制综述",
      authors: ["张三", "李四", "王五", "赵六"],
      venue: "计算机学报",
      year: 2024,
      summary: "更新后的摘要。",
    }),
  );
  const zhAssetUpdated = await handleLiteratureBridgeAction(scope, "object.asset", {
    key: "cn-survey-2024",
  });
  assert.notEqual(zhAssetUpdated.revisionSha256, zhAsset.revisionSha256);

  // Non-paper kind returns null
  assert.equal(
    await handleLiteratureBridgeAction(scope, "object.asset", { kind: "briefing", key: "cn-survey-2024" }),
    null,
  );

  // Reject path traversal
  await assert.rejects(
    () =>
      handleLiteratureBridgeAction(scope, "object.asset", {
        path: "literature/papers/../../secret",
      }),
    /PERMISSION_DENIED|escapes|Invalid/,
  );

  // Reject non-papers path
  await assert.rejects(
    () =>
      handleLiteratureBridgeAction(scope, "object.asset", {
        path: "literature/briefings/summary.md",
      }),
    /PERMISSION_DENIED|Invalid/,
  );
});
