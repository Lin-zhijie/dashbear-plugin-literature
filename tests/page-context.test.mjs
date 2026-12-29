import { test } from "node:test";
import assert from "node:assert/strict";
import {
  literatureObjectLink,
  targetContextKey,
  buildBriefingPageContext,
  buildPaperPageContext,
  classifyLiteratureOpenObjectRequest,
  MAX_PAGE_CONTEXT_DETAIL_LENGTH,
  MAX_PAGE_CONTEXT_REVISION_LENGTH,
  normalizeLiteratureObjectPath,
  pageContextSignature,
  preferredPaperDocTab,
  resolveLiteratureOpenObject,
  readingLocation,
  selectLiteraturePageContext,
} from "../src/ui/page-context.ts";

function paperEntry(overrides = {}) {
  const base = {
    key: "doi-10.1234-demo",
    group: "group",
    directory: "literature/papers/group/doi-10.1234-demo",
    name: "A Paper",
    category: "mainstream",
    summary: "PRIVATE_SUMMARY_DO_NOT_SEND",
    provenance: {
      surveyRound: 1,
      discoveredVia: "manual",
      discoveredFrom: null,
      discoveredInRun: null,
    },
    keyInfo: {
      venue: "Journal of Literature",
      year: 2026,
      authors: ["Ada Lovelace", "Grace Hopper"],
      doi: "10.1234/demo",
      arxivId: null,
      pmid: null,
      url: null,
      keywords: [],
      publicationType: "journal-article",
      openAccessStatus: null,
      sourcePlatforms: [],
      related: [],
    },
    files: { pdf: true, record: true, aiReport: true, humanReport: true },
    facts: {
      pdfBytes: 1024,
      identityStatus: "verified_by_doi",
      downloadStatus: "downloaded",
      checkedAt: "2026-12-20T10:00:00.000Z",
      missing: [],
    },
    materialHash: "material-sha-1",
  };
  return {
    ...base,
    ...overrides,
    keyInfo: { ...base.keyInfo, ...(overrides.keyInfo ?? {}) },
    files: { ...base.files, ...(overrides.files ?? {}) },
    facts: { ...base.facts, ...(overrides.facts ?? {}) },
  };
}

function briefingEntry(overrides = {}) {
  return {
    slug: "roadmap",
    title: "Roadmap Briefing",
    relativePath: "literature/briefings/roadmap.md",
    updatedAt: "2026-12-22T03:04:05.000Z",
    bytes: 2048,
    excerpt: "PRIVATE_EXCERPT_DO_NOT_SEND",
    ...overrides,
  };
}

test("paper page-context uses stable key and only public bibliographic detail", () => {
  const entry = paperEntry();
  const context = buildPaperPageContext(entry);
  assert.ok(context);
  assert.equal(context.key, "literature:paper:doi-10.1234-demo");
  assert.equal(context.title, "A Paper");
  assert.equal(context.path, "literature/papers/group/doi-10.1234-demo");
  assert.equal(context.revision, "material-sha-1");
  assert.equal(context.dirty, undefined);
  assert.equal(context.selection, undefined);
  assert.match(context.detail, /Ada Lovelace, Grace Hopper/);
  assert.match(context.detail, /Journal of Literature 2026/);
  assert.match(context.detail, /DOI: 10\.1234\/demo/);
  assert.ok(context.detail.length <= MAX_PAGE_CONTEXT_DETAIL_LENGTH);
  assert.equal(JSON.stringify(context).includes("PRIVATE_SUMMARY_DO_NOT_SEND"), false);
  assert.equal(context.detail.includes("当前查看"), false);
});

test("paper page-context marks unsaved drafts without leaking content and caps detail", () => {
  const entry = paperEntry({
    keyInfo: {
      authors: Array.from({ length: 40 }, (_, index) => `Author ${index} ${"x".repeat(30)}`),
    },
  });
  const context = buildPaperPageContext(entry, {
    [`${entry.directory}/report-ai.md`]: "UNSAVED_SECRET_DRAFT",
  });
  assert.ok(context);
  assert.equal(context.dirty, true);
  assert.ok(context.detail.length <= MAX_PAGE_CONTEXT_DETAIL_LENGTH);
  assert.match(context.detail, /DOI: 10\.1234\/demo/);
  assert.match(context.detail, /含未保存草稿/);
  assert.equal(JSON.stringify(context).includes("UNSAVED_SECRET_DRAFT"), false);

  const sectionHidden = buildPaperPageContext(entry, {
    [`${entry.directory}/report-ai.md`]: "UNSAVED_SECRET_DRAFT",
  }, { docTab: "ai", section: "DRAFT_HEADING_SHOULD_STAY_PRIVATE" });
  assert.ok(sectionHidden);
  assert.equal(sectionHidden.dirty, true);
  assert.equal(sectionHidden.detail.includes("DRAFT_HEADING_SHOULD_STAY_PRIVATE"), false);
  assert.match(sectionHidden.detail, /含未保存草稿/);

  const humanContext = buildPaperPageContext(entry, {
    [`${entry.directory}\\report-human.md`]: "ANOTHER_SECRET_DRAFT",
  });
  assert.ok(humanContext);
  assert.equal(humanContext.dirty, true);
  assert.equal(JSON.stringify(humanContext).includes("ANOTHER_SECRET_DRAFT"), false);
});

test("paper page-context reports the open tab, comparison, page and section without bodies", () => {
  const paper = paperEntry();
  const ai = buildPaperPageContext(paper, undefined, { docTab: "ai", section: "方法" });
  assert.ok(ai);
  assert.equal(ai.path, `${paper.directory}/report-ai.md`);
  assert.match(ai.detail, /当前查看：AI 精读/);
  assert.match(ai.detail, /当前小节：方法/);
  assert.match(ai.detail, /DOI: 10\.1234\/demo/);
  assert.equal("selection" in ai, false);
  assert.deepEqual(
    resolveLiteratureOpenObject({ path: ai.path }, [paper], []),
    { kind: "paper", paperKey: paper.key, docTab: "ai" },
  );

  const pdf = buildPaperPageContext(paper, undefined, { docTab: "pdf", pdfPage: 7 });
  assert.equal(pdf.path, `${paper.directory}/paper.pdf`);
  assert.match(pdf.detail, /当前查看：PDF 正文/);
  assert.match(pdf.detail, /当前第 7 页/);

  const compared = buildPaperPageContext(paper, undefined, {
    docTab: "human",
    comparingPdf: true,
    pdfPage: 12,
    section: "讨论",
  });
  assert.equal(compared.path, `${paper.directory}/report-human.md`);
  assert.match(compared.detail, /当前查看：人类笔记/);
  assert.match(compared.detail, /正在对照 PDF 正文第 12 页/);
  assert.match(compared.detail, /当前小节：讨论/);

  const record = buildPaperPageContext(paper, undefined, { docTab: "record" });
  assert.equal(record.path, `${paper.directory}/record.json`);
  assert.match(record.detail, /当前查看：规范记录/);

  const invalidPage = buildPaperPageContext(paper, undefined, { docTab: "pdf", pdfPage: 0 });
  assert.doesNotMatch(invalidPage.detail, /第 0 页/);
  const fractionalPage = buildPaperPageContext(paper, undefined, { docTab: "pdf", pdfPage: 3.9 });
  assert.match(fractionalPage.detail, /当前第 3 页/);

  const missing = paperEntry({ files: { pdf: false, aiReport: false, humanReport: false, record: false } });
  assert.equal(buildPaperPageContext(missing, undefined, { docTab: "ai" }).path, missing.directory);
  assert.match(buildPaperPageContext(missing, undefined, { docTab: "ai" }).detail, /尚未生成/);
  assert.match(buildPaperPageContext(missing, undefined, { docTab: "human" }).detail, /尚未记录/);
  assert.match(buildPaperPageContext(missing, undefined, { docTab: "record" }).detail, /尚未建档/);
  assert.match(buildPaperPageContext(missing, undefined, { docTab: "pdf" }).detail, /尚无本地 PDF/);

  const nonstandard = paperEntry({ key: "nonstandard", pdfFile: "article.pdf" });
  assert.equal(
    buildPaperPageContext(nonstandard, undefined, { docTab: "pdf" }).path,
    `${nonstandard.directory}/article.pdf`,
  );

  const loose = paperEntry({ key: "loose", directory: "literature/papers/inbox", looseFile: "chapter 1.pdf" });
  const looseAi = buildPaperPageContext(loose, undefined, { docTab: "ai" });
  assert.equal(looseAi.path, "literature/papers/inbox/chapter 1.pdf");
  assert.match(looseAi.detail, /散放 PDF 尚未整理为独立目录/);
});

test("page-context paths stay project-relative and never leak external locations", () => {
  const reference = paperEntry({
    key: "reference",
    directory: "C:\\Users\\alice\\secret\\papers\\ref",
    reference: true,
    files: { pdf: false, aiReport: false, humanReport: false, record: true },
  });
  const referencePdf = buildPaperPageContext(reference, undefined, { docTab: "pdf" });
  assert.ok(referencePdf);
  assert.equal(referencePdf.path, undefined);
  assert.equal(JSON.stringify(referencePdf).includes("alice"), false);
  assert.equal(JSON.stringify(referencePdf).includes("C:"), false);
  assert.match(referencePdf.detail, /外部引用/);

  const traversal = paperEntry({ directory: "literature/papers/../secret" });
  assert.equal(buildPaperPageContext(traversal).path, undefined);

  const unsafeBriefing = buildBriefingPageContext(briefingEntry({ relativePath: "C:\\Users\\alice\\briefing.md" }));
  assert.equal(unsafeBriefing.path, undefined);
  assert.equal(JSON.stringify(unsafeBriefing).includes("alice"), false);
});

test("paper page-context normalizes paths and falls back to checkedAt revision", () => {
  const loose = paperEntry({
    key: "slug-loose",
    directory: "literature\\papers\\inbox",
    looseFile: "chapter 1.pdf",
    materialHash: null,
    facts: { sha256: "", checkedAt: "2026-12-01T00:00:00.000Z" },
  });
  const context = buildPaperPageContext(loose);
  assert.ok(context);
  assert.equal(context.path, "literature/papers/inbox/chapter 1.pdf");
  assert.equal(context.revision, "2026-12-01T00:00:00.000Z");

  const longRevision = paperEntry({ materialHash: "h".repeat(400) });
  const cappedRevision = buildPaperPageContext(longRevision);
  assert.ok(cappedRevision.revision.length <= MAX_PAGE_CONTEXT_REVISION_LENGTH);
  assert.ok(cappedRevision.revision.endsWith("…"));

  const huge = paperEntry({ keyInfo: { venue: "V".repeat(2000), authors: ["A".repeat(2000)] } });
  const hugeContext = buildPaperPageContext(huge, undefined, {
    docTab: "ai",
    section: "S".repeat(300),
  });
  assert.ok(hugeContext.detail.length <= MAX_PAGE_CONTEXT_DETAIL_LENGTH);
  assert.ok(hugeContext.detail.endsWith("…"));
});

test("briefing page-context is stable and never includes excerpt or draft", () => {
  const briefing = briefingEntry();
  const context = buildBriefingPageContext(briefing, undefined, { section: "关键趋势" });
  assert.ok(context);
  assert.equal(context.key, "literature:briefing:roadmap");
  assert.equal(context.title, "Roadmap Briefing");
  assert.equal(context.path, "literature/briefings/roadmap.md");
  assert.equal(context.revision, briefing.updatedAt);
  assert.match(context.detail, /当前查看：领域简报/);
  assert.match(context.detail, /当前小节：关键趋势/);
  assert.equal("selection" in context, false);
  assert.equal(JSON.stringify(context).includes("PRIVATE_EXCERPT_DO_NOT_SEND"), false);

  const dirty = buildBriefingPageContext(briefing, {
    [briefing.relativePath]: "SECRET_BRIEFING_DRAFT",
  }, { section: "SECRET_DRAFT_SECTION" });
  assert.ok(dirty);
  assert.equal(dirty.dirty, true);
  assert.match(dirty.detail, /含未保存草稿/);
  assert.equal(JSON.stringify(dirty).includes("SECRET_BRIEFING_DRAFT"), false);
  assert.equal(JSON.stringify(dirty).includes("SECRET_DRAFT_SECTION"), false);

  const capped = buildBriefingPageContext(briefingEntry({ updatedAt: "t".repeat(400) }));
  assert.ok(capped.revision.length <= MAX_PAGE_CONTEXT_REVISION_LENGTH);
  assert.ok(capped.revision.endsWith("…"));
});

test("selector follows the visible view and signatures suppress unchanged context", () => {
  const paper = paperEntry();
  const briefing = briefingEntry();
  assert.equal(selectLiteraturePageContext({ view: "catalog", entry: paper, briefing }), null);
  assert.equal(selectLiteraturePageContext({ view: "browse", entry: null, briefing }), null);
  assert.equal(selectLiteraturePageContext({ view: "briefings", entry: paper, briefing: null }), null);
  assert.equal(buildPaperPageContext(null), null);
  assert.equal(buildBriefingPageContext(null), null);

  const paperContext = selectLiteraturePageContext({ view: "browse", entry: paper, briefing });
  const briefingContext = selectLiteraturePageContext({ view: "briefings", entry: paper, briefing });
  assert.ok(paperContext);
  assert.ok(briefingContext);
  assert.equal(paperContext.key, "literature:paper:doi-10.1234-demo");
  assert.equal(briefingContext.key, "literature:briefing:roadmap");
  assert.notEqual(paperContext.key, briefingContext.key);

  const baseSignature = pageContextSignature(paperContext);
  assert.equal(baseSignature, pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paperEntry(),
    briefing,
  })));
  const draftPath = `${paper.directory}/report-human.md`;
  const firstDraftSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    drafts: { [draftPath]: "first draft" },
  }));
  const secondDraftSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    drafts: { [draftPath]: "second draft" },
  }));
  assert.notEqual(baseSignature, firstDraftSignature);
  assert.equal(firstDraftSignature, secondDraftSignature);

  const aiSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    paperView: { docTab: "ai" },
  }));
  const pdfSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    paperView: { docTab: "pdf" },
  }));
  const pageSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    paperView: { docTab: "pdf", pdfPage: 2 },
  }));
  const sectionSignature = pageContextSignature(selectLiteraturePageContext({
    view: "browse",
    entry: paper,
    briefing,
    paperView: { docTab: "ai", section: "方法" },
  }));
  assert.notEqual(baseSignature, aiSignature);
  assert.notEqual(aiSignature, pdfSignature);
  assert.notEqual(pdfSignature, pageSignature);
  assert.notEqual(aiSignature, sectionSignature);
  const briefingSectionSignature = pageContextSignature(selectLiteraturePageContext({
    view: "briefings",
    entry: paper,
    briefing,
    briefingView: { section: "结论" },
  }));
  assert.notEqual(pageContextSignature(briefingContext), briefingSectionSignature);
  assert.equal(pageContextSignature(null), "null");
  assert.notEqual(pageContextSignature(null), baseSignature);
});

test("typed links round-trip the reported key and reject missing or contradictory materials", () => {
  const paper = paperEntry();
  const brief = briefingEntry({ slug: paper.key });
  const context = buildPaperPageContext(paper, {}, { docTab: "pdf" });
  const link = new URL(literatureObjectLink(context, 3));
  const request = { requestId: "go", kind: "paper", key: decodeURIComponent(link.pathname.split("/").at(-1)),
    page: Number(link.searchParams.get("page")), path: link.searchParams.get("path") };
  assert.equal(request.page, 3);
  assert.equal(targetContextKey(resolveLiteratureOpenObject(request, [paper], [brief])), context.key);
  assert.equal(resolveLiteratureOpenObject({ kind: "paper", key: paper.key }, [paper], [brief]).kind, "paper");
  assert.equal(resolveLiteratureOpenObject({ kind: "briefing", key: paper.key }, [paper], [brief]).kind, "briefing");
  for (const patch of [
    { kind: "unsupported" }, { kind: "briefing" }, { key: "missing" },
    { path: paper.directory + "/missing.pdf" }, { page: 0 }, { page: 2.5 }, { page: "3" },
    { path: paper.directory + "/report-ai.md" }, { path: brief.relativePath },
  ]) assert.equal(resolveLiteratureOpenObject({ ...request, ...patch }, [paper], [brief]), null);
  assert.equal(resolveLiteratureOpenObject({ kind: "material", path: brief.relativePath }, [], [brief]).kind, "briefing");
  assert.equal(resolveLiteratureOpenObject({ kind: "material", path: paper.directory + "/report-ai.md" }, [paper], []).docTab, "ai");
  assert.equal(resolveLiteratureOpenObject({ kind: "material", path: paper.directory + "/report-ai.md" },
    [paperEntry({ files: { aiReport: false } })], []), null);
});

test("open-object paths are normalized safely and reject traversal or foreign roots", () => {
  assert.equal(
    normalizeLiteratureObjectPath("literature\\papers\\group\\doi-10.1234-demo\\paper.pdf"),
    "literature/papers/group/doi-10.1234-demo/paper.pdf",
  );
  assert.equal(normalizeLiteratureObjectPath("./literature/papers/group/key/"), "literature/papers/group/key");
  assert.equal(normalizeLiteratureObjectPath("literature/papers/../secret"), null);
  assert.equal(normalizeLiteratureObjectPath("/literature/papers/group/key"), null);
  assert.equal(normalizeLiteratureObjectPath("C:\\workspace\\literature\\papers\\group\\key"), null);
  assert.equal(normalizeLiteratureObjectPath("https://example.test/literature/papers/group/key"), null);
  assert.equal(normalizeLiteratureObjectPath("other/papers/group/key"), null);
});

test("open-object prefers actual paper materials and honors explicit material paths", () => {
  const entry = paperEntry();
  assert.equal(preferredPaperDocTab(entry), "pdf");
  assert.equal(preferredPaperDocTab(paperEntry({ files: { pdf: false, aiReport: true } })), "ai");
  assert.equal(preferredPaperDocTab(paperEntry({ files: { pdf: false, aiReport: false, humanReport: true } })), "human");
  assert.equal(preferredPaperDocTab(paperEntry({ files: { pdf: false, aiReport: false, humanReport: false, record: true } })), "record");
  assert.equal(preferredPaperDocTab(paperEntry({ reference: true, files: { pdf: false, aiReport: true } })), "pdf");

  assert.deepEqual(
    resolveLiteratureOpenObject({ path: entry.directory }, [entry], []),
    { kind: "paper", paperKey: entry.key, docTab: "pdf" },
  );
  assert.equal(resolveLiteratureOpenObject({ path: `${entry.directory}/paper.pdf` }, [entry], [])?.docTab, "pdf");
  assert.equal(resolveLiteratureOpenObject({ path: `${entry.directory}/report-ai.md` }, [entry], [])?.docTab, "ai");
  assert.equal(resolveLiteratureOpenObject({ path: `${entry.directory}/report-human.md` }, [entry], [])?.docTab, "human");
  assert.equal(resolveLiteratureOpenObject({ path: `${entry.directory}/record.json` }, [entry], [])?.docTab, "record");
  assert.equal(
    resolveLiteratureOpenObject({ path: `${entry.directory}/figures/chart.png` }, [entry], [])?.docTab,
    "pdf",
  );

  const fallback = paperEntry({ files: { pdf: true, aiReport: false } });
  assert.equal(resolveLiteratureOpenObject({ path: `${fallback.directory}/report-ai.md` }, [fallback], [])?.docTab, "pdf");

  const nonstandard = paperEntry({ key: "nonstandard", pdfFile: "article.pdf" });
  assert.deepEqual(
    resolveLiteratureOpenObject({ path: `${nonstandard.directory}/article.pdf` }, [nonstandard], []),
    { kind: "paper", paperKey: "nonstandard", docTab: "pdf" },
  );

  const loose = paperEntry({ key: "loose", directory: "literature/papers/inbox", looseFile: "chapter 1.pdf" });
  assert.deepEqual(
    resolveLiteratureOpenObject({ path: "literature/papers/inbox/chapter 1.pdf" }, [loose], []),
    { kind: "paper", paperKey: "loose", docTab: "pdf" },
  );
  assert.equal(resolveLiteratureOpenObject({ path: "literature/papers/inbox" }, [loose], []), null);
});

test("open-object matches briefings and never falls back to another entry", () => {
  const paper = paperEntry();
  const briefing = briefingEntry();
  assert.deepEqual(
    resolveLiteratureOpenObject({ path: "literature/briefings/roadmap.md" }, [paper], [briefing]),
    { kind: "briefing", slug: "roadmap" },
  );
  assert.equal(
    resolveLiteratureOpenObject({ path: "literature/papers/group/missing/paper.pdf" }, [paper], [briefing]),
    null,
  );
  assert.equal(resolveLiteratureOpenObject({ path: "literature/README.md" }, [paper], [briefing]), null);
  assert.equal(
    resolveLiteratureOpenObject({ path: "literature/briefings/missing.md" }, [paper], [briefing]),
    null,
  );

  const duplicatePaper = paperEntry({ key: "duplicate" });
  assert.equal(
    resolveLiteratureOpenObject({ path: paper.directory }, [paper, duplicatePaper], [briefing]),
    null,
  );
});

test("open-object supports unambiguous keys and classifies requests for readiness", () => {
  const paper = paperEntry();
  const briefing = briefingEntry();
  assert.deepEqual(
    resolveLiteratureOpenObject({ key: paper.key }, [paper], [briefing]),
    { kind: "paper", paperKey: paper.key, docTab: "pdf" },
  );
  assert.deepEqual(
    resolveLiteratureOpenObject({ key: `literature:paper:${paper.key}` }, [paper], null),
    { kind: "paper", paperKey: paper.key, docTab: "pdf" },
  );
  assert.deepEqual(
    resolveLiteratureOpenObject({ key: "literature:briefing:roadmap" }, [paper], [briefing]),
    { kind: "briefing", slug: "roadmap" },
  );
  assert.deepEqual(
    resolveLiteratureOpenObject({ key: "roadmap" }, [paper], [briefing]),
    { kind: "briefing", slug: "roadmap" },
  );
  assert.equal(
    resolveLiteratureOpenObject({ key: paper.key }, [paper], [briefingEntry({ slug: paper.key })]),
    null,
  );
  assert.equal(resolveLiteratureOpenObject({ key: paper.key }, [paper], null), null);
  assert.equal(resolveLiteratureOpenObject({ key: "missing-key" }, [paper], [briefing]), null);
  assert.deepEqual(
    resolveLiteratureOpenObject({ path: "literature/briefings/roadmap.md", key: paper.key }, [paper], [briefing]),
    { kind: "briefing", slug: "roadmap" },
  );
  assert.equal(
    resolveLiteratureOpenObject({ path: "literature/papers/group/missing/paper.pdf", key: paper.key }, [paper], [briefing]),
    null,
  );

  assert.equal(classifyLiteratureOpenObjectRequest({ path: `${paper.directory}/paper.pdf` }).kind, "paper");
  assert.equal(classifyLiteratureOpenObjectRequest({ path: "literature/briefings/roadmap.md" }).kind, "briefing");
  assert.equal(classifyLiteratureOpenObjectRequest({ path: "../escape" }).kind, "invalid");
  assert.equal(classifyLiteratureOpenObjectRequest({ key: `literature:paper:${paper.key}` }).kind, "paper");
  assert.equal(classifyLiteratureOpenObjectRequest({ key: "unknown" }).kind, "unknown-key");
  assert.equal(classifyLiteratureOpenObjectRequest({}).kind, "empty");
});

test("automatic location follows overlays, lists, headings and PDF without selections or citation detail", () => {
  const paper = buildPaperPageContext(paperEntry({ name: "https://private" }));
  const at = (view, options, overlay = null) => readingLocation(view === "catalog" ? null : paper, view, options, overlay, 2, true);
  assert.equal(at("catalog", {}).title, "待下载论文");
  assert.equal(at("catalog", {}).location, "第 2 页");
  assert.equal(at("browse", {}, "add").title, "收录论文");
  assert.equal(at("browse", {}, "loading").path, undefined);
  const pdf = at("browse", { docTab: "pdf", pdfPage: 7 });
  assert.equal(pdf.location, "PDF 正文 · 第 7 页");
  assert.notEqual(pageContextSignature(pdf), pageContextSignature(at("browse", { docTab: "pdf", pdfPage: 8 })));
  const notes = at("browse", { docTab: "human", section: "2", comparingPdf: true, pdfPage: 8 });
  assert.equal(notes.location, "人类笔记 · 第 2 节 · 对照 PDF · 第 8 页");
  assert.doesNotMatch(JSON.stringify(notes), /private|Lovelace|revision|detail|selection/);
  assert.equal(at("briefings", { section: "private text", docTab: "pdf", pdfPage: 7 }).location, "领域简报");
});
