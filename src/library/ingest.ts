import { deriveGap } from "../domain/literature-gap.js";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  deriveCorpusKey,
  type LiteratureCorpusEntry as Paper,
} from "../domain/literature-corpus.js";
import {
  normalizeDoi,
  normalizeTitle,
  parseArxivId,
  type DownloadLiteratureResult,
} from "../domain/literature.js";
import {
  decidePublication,
  downloadLiteraturePdf,
  extractPdfTextAndMetadata,
  validatePdfBytes,
  type DownloadRuntime,
} from "../core/literature-download.js";
import { LiteratureSourceClient } from "../core/literature-sources.js";
import { readSinglePaper } from "../core/literature-corpus.js";
import { bindMaterial } from "./material.js";
import { digest, locked, segment, within } from "./storage.js";
import { normalizeItem, type Source } from "./import.js";
import { prepareGroups, folderOf, folderParts, withFolders } from "./folders.js";
import { assign, findGroup, loadGroups, suggest } from "./groups.js";
import { recordAt, scanLibrary, syncSnapshot } from "./catalog.js";
import { isPendingDownload } from "./downloads.js";

export const options = z.object({
  mode: z.enum(["copy", "reference"]).default("reference"),
  dryRun: z.boolean().default(false),
  groups: z.array(z.string()).default([]),
  round: z.number().int().min(1).max(999).optional(),
  folder: z.string().min(1).optional(),
  createGroup: z.boolean().default(false),
  online: z.boolean().default(false),
  metadataOnly: z.boolean().default(false),
  engine: z.enum(["browser", "http", "auto"]).default("auto"),
  useSystemProxy: z.boolean().default(false),
});
type Options = z.infer<typeof options>;
type Item = ReturnType<typeof normalizeItem>;
function candidateUrlsFor(
  item: Item,
  fallback?: { doi?: string | null; arxivId?: string | null; pmid?: string | null; url?: string | null },
): string[] {
  const urls: string[] = [];
  const push = (raw?: string | null) => {
    const trimmed = raw?.trim();
    if (trimmed && !urls.includes(trimmed)) urls.push(trimmed);
  };
  push(item.url);
  const doi = item.doi ?? normalizeDoi(fallback?.doi);
  const arxivId = item.arxivId ?? fallback?.arxivId;
  const pmid = item.pmid ?? fallback?.pmid;
  if (doi) push("https://doi.org/" + doi);
  if (arxivId) push("https://arxiv.org/pdf/" + arxivId);
  if (pmid) push("https://pubmed.ncbi.nlm.nih.gov/" + pmid + "/");
  push(fallback?.url);
  return urls;
}
function urlFor(item: Item) {
  return candidateUrlsFor(item)[0] ?? null;
}
function match(entries: Paper[], item: Item, hash?: string) {
  const base = parseArxivId(item.arxivId)?.base;
  const hits = entries.filter((e) => {
    const doi = normalizeDoi(e.keyInfo.doi);
    const samePreprint =
      base &&
      parseArxivId(e.keyInfo.arxivId)?.base === base &&
      !!doi === !!item.doi;
    return (
      (hash && e.materialHash === hash) ||
      (item.doi && item.doi === doi) ||
      samePreprint ||
      (item.pmid && e.keyInfo.pmid === item.pmid) ||
      (item.url && item.url === e.keyInfo.url)
    );
  });
  if (hits.length > 1)
    throw new Error(
      "多个标识指向不同记录 " + hits.map((h) => h.directory).join(", "),
    );
  const hit = hits[0];
  if (hit) {
    const id = hit.keyInfo;
    if (
      (item.doi && id.doi && normalizeDoi(id.doi) !== item.doi) ||
      (item.pmid && id.pmid && id.pmid !== item.pmid) ||
      (base && id.arxivId && parseArxivId(id.arxivId)?.base !== base) ||
      (item.arxivId?.match(/v\d+$/) &&
        id.arxivId?.match(/v\d+$/) &&
        id.arxivId !== item.arxivId)
    )
      throw new Error("标识或版本冲突，保留原文 " + hit.directory);
    return hit;
  }
  const similar = entries.find(
    (e) =>
      e.name &&
      item.title &&
      normalizeTitle(e.name) === normalizeTitle(item.title),
  );
  if (
    similar &&
    !(base && similar.keyInfo.doi && !item.doi) &&
    !(item.doi && similar.keyInfo.arxivId && !similar.keyInfo.doi)
  ) {
    if (
      !hash &&
      !item.doi &&
      !item.arxivId &&
      !item.pmid &&
      !item.url &&
      item.year &&
      item.year === similar.keyInfo.year &&
      item.authors?.length &&
      JSON.stringify(item.authors) ===
        JSON.stringify(similar.keyInfo.authors) &&
      entries.filter(
        (e) => e.name && normalizeTitle(e.name) === normalizeTitle(item.title!),
      ).length === 1
    )
      return similar;
    throw new Error("同题名候选需核对 " + similar.directory);
  }
  return undefined;
}
function newKey(item: Item, hash: string | undefined, entries: Paper[]) {
  let key =
    deriveCorpusKey(item) ??
    (hash
      ? "file-" + hash.slice(0, 20)
      : item.url
        ? "url-" + digest(item.url).slice(0, 20)
        : null);
  if (!key) throw new Error("缺少可识别的论文标识、标题或 PDF");
  const suffix = digest(
    item.doi || item.arxivId || item.pmid || hash || key,
  ).slice(0, 12);
  if (
    key.length > 120 ||
    entries.some((e) => e.key.toLowerCase() === key!.toLowerCase())
  )
    key = key.slice(0, 110) + "-" + suffix;
  if (entries.some((e) => e.key.toLowerCase() === key!.toLowerCase()))
    throw new Error("论文键冲突 " + key);
  return segment(key);
}
function describe(p: Item, hash: string | undefined) {
  return [p.doi, p.arxivId, p.pmid, p.title, hash].filter(Boolean).join(" · ");
}
async function readLocal(file: string) {
  const st = await fs.lstat(file);
  if (!st.isFile()) throw new Error("需要普通 PDF 文件");
  const buf = await fs.readFile(file);
  if (!validatePdfBytes(buf)) throw new Error("PDF 格式错误或文件不完整");
  const meta = extractPdfTextAndMetadata(buf);
  return {
    buf,
    hash: digest(buf),
    title: meta.infoTitle,
    doi: normalizeDoi(meta.xmpDoi ?? meta.metaDois[0]),
    arxivId: meta.stampArxivIds[0]?.normalized,
  };
}

// 只填空缺并保留字段来源。PDF 只能提供题名和作者，不推断年份与出版物。
function fillMissing(item: Item, fields: Partial<Pick<Item, "title" | "authors" | "year" | "venue">>,
  platform: string, url: string | null, pdf = false) {
  const filled: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const prev = item[key as keyof Item];
    if ((Array.isArray(prev) ? prev.length : prev) || !(Array.isArray(value) ? value.length : value)) continue;
    Object.assign(item, { [key]: value });
    (item.field_sources ??= {})[key] = [{ platform, source_url: url,
      checked_at: new Date().toISOString(), evidence_type: pdf ? "pdf_text" : "source_metadata" }];
    filled.push(key);
  }
  return filled;
}

async function one(
  root: string,
  source: Source,
  opts: Options,
  runtime: DownloadRuntime,
  client: LiteratureSourceClient,
  batch?: Awaited<ReturnType<typeof scanLibrary>>,
) {
  if (source.error) throw new Error(source.error);
  const item = normalizeItem(source.data);
  const snapshot = batch ?? (await scanLibrary(root));
  const existing = opts.online ? match(snapshot.entries, item) : undefined;
  // 重复收录完整正文、预览均不发请求。来源不可用时仍可继续核验原文。
  if (opts.online && !opts.dryRun && (!existing || isPendingDownload(existing)) &&
      (item.doi || item.arxivId || item.pmid) &&
      (!item.title || !item.authors?.length || !item.year || !item.venue)) {
    const resolved = await client.resolve({
      ...(item.doi && { doi: item.doi }), ...(item.arxivId && { arxivId: item.arxivId }),
      ...(item.pmid && { pmid: item.pmid }), timeoutMs: 5000, maxRetries: 0,
    }).catch(() => null);
    const candidate = resolved?.outcome === "resolved" && resolved.candidates.find(c => {
      const requested = parseArxivId(item.arxivId), actual = parseArxivId(c.arxivId);
      if (requested?.version && actual?.version && requested.version !== actual.version) return false;
      const ids = [[item.doi, c.doi], [item.pmid, c.pmid],
        [requested?.base, actual?.base]].filter(([a,b]) => a && b);
      return ids.length && ids.every(([a,b]) => a === b);
    });
    if (candidate) {
      const { title, authors, year, venue, source, url } = candidate;
      fillMissing(item, { title, authors, year, venue }, source, url ?? urlFor(item));
    }
  }
  const expect = {
    ...(item.doi ? { doi: item.doi } : {}),
    ...(item.title ? { title: item.title } : {}),
    ...(item.arxivId ? { arxivId: item.arxivId } : {}),
    ...(item.authors?.[0] ? { firstAuthor: item.authors[0] } : {}),
  };
  const local = source.file ? await readLocal(source.file) : undefined;
  if (local) {
    item.title ??= local.title;
    item.doi ??= local.doi;
    item.arxivId ??= local.arxivId ?? null;
  }
  const book = await loadGroups(root, snapshot);
  await prepareGroups(root, snapshot, book, opts.groups, opts.createGroup, true);
  const initial = match(snapshot.entries, item, local?.hash);
  // 补下已有书目时，调用方只给标识也要以库内题名和首作者核验。
  if (initial) {
    if (initial.keyInfo.doi) expect.doi = initial.keyInfo.doi;
    if (initial.name) expect.title = initial.name;
    if (initial.keyInfo.authors[0]) expect.firstAuthor = initial.keyInfo.authors[0];
    if (initial.keyInfo.arxivId) expect.arxivId = initial.keyInfo.arxivId;
  }
  const hint = suggest(book.groups, [
    {
      title: item.title,
      keywords: item.keywords ?? [],
      summary: item.summary ?? null,
      folder: source.label ?? "",
    },
  ]).suggestions[0]!.candidates;
  const candidateUrls = candidateUrlsFor(item, initial?.keyInfo);
  const url = candidateUrls[0] ?? null;
  if (!source.file && !item.title && !url)
    throw new Error("没有可用的标题、地址或标识");
  if (opts.dryRun)
    return {
      status: "preview",
      key: initial?.key ?? newKey(item, local?.hash, snapshot.entries),
      action: initial ? (initial.files.pdf ? "reuse" : "supplement") : "create",
      description: describe(item, local?.hash),
      suggestions: hint,
    };
  const shouldDownload =
    opts.online &&
    !source.file &&
    !opts.metadataOnly &&
    (!initial || isPendingDownload(initial)) &&
    candidateUrls.length > 0;
  const stage = await within(root, "literature", ".staging", randomUUID());
  let tmp = path.join(stage, "paper.pdf");
  let usedUrl = url;
  let result: DownloadLiteratureResult | undefined;
  let pdfFields: string[] = [];
  let hash = local?.hash, issue: string | undefined;
  try {
    if (shouldDownload) {
      await fs.mkdir(stage, { recursive: true });
      const fallbackWarnings: string[] = [];
      let published = false;
      for (let i = 0; i < candidateUrls.length; i++) {
        const targetUrl = candidateUrls[i]!;
        const attemptPath = path.join(stage, `paper-${i}.pdf`);
        const attempt = await downloadLiteraturePdf(
          {
            url: targetUrl,
            outputPath: attemptPath,
            expect,
            engine: opts.engine,
            useSystemProxy: opts.useSystemProxy,
            ephemeralProfile: true,
            cleanupProfile: true,
            quarantineOnMismatch: false,
          },
          runtime,
        );
        const check = attempt.identityCheck;
        if (attempt.path && check && decidePublication(check) === "publish") {
          result = attempt;
          tmp = attempt.path;
          usedUrl = targetUrl;
          if (fallbackWarnings.length > 0) {
            result.manifest.warnings = [...fallbackWarnings, ...result.manifest.warnings];
          }
          hash = result.manifest.sha256 ?? digest(await fs.readFile(tmp));
          const { title, authors } = check.found;
          pdfFields = fillMissing(item, { title, authors }, "literature_verify_pdf", usedUrl, true);
          published = true;
          break;
        }
        // 主 URL 失败或身份未发布（例如失效第三方主页、无 DOI 预印本）时，记录回退线索并继续尝试官方 DOI/标识地址。
        if (!result || (result.manifest.downloadStatus !== "downloaded" && attempt.manifest.downloadStatus === "downloaded")) {
          result = attempt;
          usedUrl = targetUrl;
        }
        if (i + 1 < candidateUrls.length) {
          fallbackWarnings.push(
            `Primary URL (${targetUrl}) did not yield a verified PDF (${attempt.manifest.errorCategory ?? attempt.manifest.downloadStatus}); fell back to ${candidateUrls[i + 1]}.`,
          );
        }
      }
      if (!published) {
        if (result && fallbackWarnings.length > 0) {
          result.manifest.warnings = [...fallbackWarnings, ...result.manifest.warnings];
        }
        issue = result?.manifest.errorMessage ?? "未取得已核验全文";
      }
    }
    const publish = async () => {
      const scan = batch ?? (await scanLibrary(root));
      const old = match(scan.entries, item, hash);
      const key = old?.key ?? newKey(item, hash, scan.entries);
      if (
        scan.issues.some(
          (i) =>
            i.key === key &&
            ["record_unreadable", "duplicate_key"].includes(i.kind),
        )
      )
        throw new Error("需要先处理重复目录或记录异常 " + key);
      const groupBook = await loadGroups(root, scan);
      const selected = await prepareGroups(root, scan, groupBook, opts.groups, opts.createGroup);
      const primary = selected[0];
      const folder = primary?.folder;
      let dir = old
        ? await within(root, old.directory)
        : await within(
            root,
            "literature",
            "papers",
            ...(folder ? folderParts(folder, scan) : []),
            key,
          );
      const before = old
        ? await recordAt(root, old)
        : {
            record: {} as Record<string, unknown>,
            raw: null,
            target: path.join(dir, "record.json"),
          };
      const record = { ...before.record };
      const values = {
        ...item,
        url,
        discoveredVia:
          item.discoveredVia ?? (opts.online ? "keyword" : "manual"),
        surveyRound: item.surveyRound ?? opts.round,
      };
      const provenance = { ...(record.field_sources as object) };
      for (const [k, v] of Object.entries(values)) {
        if (k === "field_sources" || v == null || v === "") continue;
        if (record[k] == null || record[k] === "" || (Array.isArray(record[k]) && !record[k].length)) {
          record[k] = v;
          const field = k === "arxivId" ? "arxiv_id" : k === "pmid" ? "pubmed_id" : k;
          if (item.field_sources?.[field]) Object.assign(provenance, { [field]: item.field_sources[field] });
        }
      }
      if (Object.keys(provenance).length) record.field_sources = provenance;
      record.schemaVersion ??= 2;
      record.key ??= key;

      let candidate: string | undefined;
      if (!old?.files.pdf && !old?.reference && result) {
        // 候选永远位于 papers 之外，清单只把正文目标路径视为已发布。
        if (decidePublication(result.identityCheck) === "review" && result.quarantinedPath) {
          const target = await within(root, "literature", "review", randomUUID() + ".pdf");
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.link(result.quarantinedPath, target);
          candidate = path.relative(root, target);
        }
        const { pdfPath: _, ...verification } = result.identityCheck ?? {};
        const previous = { ...(record.evidence as Record<string, unknown> | undefined) };
        if (previous.candidate) {
          // 新回执不能指向旧下载；保留旧候选与核验依据的对应关系。
          previous.history = [...(Array.isArray(previous.history) ? previous.history : []),
            { candidate: previous.candidate, verification: previous.verification, checkedAt: previous.checkedAt }];
          delete previous.candidate;
          delete previous.verification;
        }
        record.evidence = {
          ...previous,
          ...(result.identityCheck && { verification }),
          ...(candidate && { candidate }),
          ...(pdfFields.length && { pdfFields }),
          paperIdentityStatus: result.manifest.paperIdentityStatus,
          checkedAt: new Date().toISOString(),
          downloadStatus: result.manifest.downloadStatus,
          manifest: result.manifest,
        };
      }
      const attach = await bindMaterial({
        root, entry: old, dir, before, record, expectedHash: hash,
        ...(Object.keys(expect).length && { independent: expect }),
        file: source.file ?? (shouldDownload && hash ? tmp : undefined),
        mode: source.file && opts.mode === "reference" ? "reference" : "managed",
      }).catch(async error => {
        if (candidate) await fs.unlink(path.join(root, candidate));
        throw error;
      });
      let added: string[] = [];
      try {
        const grouping =
          opts.groups.length ||
          (!old && groupBook.groups.some((g) => g.kind === "manual" && g.auto));
        if (batch || grouping) {
          const updated = await readSinglePaper(
            root,
            dir,
            key,
            old ? old.group : (folder ?? null),
          );
          if (!updated) throw new Error("论文写入后被移走");
          if (old) scan.entries[scan.entries.indexOf(old)] = updated;
          else scan.entries.push(updated);
        }
        if (grouping) {
          added = assign(
            groupBook.groups,
            scan.entries,
            [key],
            selected.map(g => g.id),
            !old,
          );
          const paper = scan.entries.find((e) => e.key === key)!;
          if (added.length || (primary && !paper.group)) {
            const first = primary ?? findGroup(groupBook.groups, added[0]!);
            await withFolders(root, scan, async (io) => {
              if (!paper.group) {
                const folder = folderOf(groupBook.groups, first);
                await io.place(paper, folder);
              }
              await groupBook.save();
            });
            dir = path.join(root, paper.directory);
          }
        }
      } catch (error) {
        added = [];
        issue = [issue, "论文已保存，分组需重试 " + String(error)]
          .filter(Boolean)
          .join(" · ");
      }
      return {
        status: issue
          ? "review"
          : old
            ? attach
              ? "supplemented"
              : "reused"
            : "added",
        key,
        directory: path.relative(root, dir),
        paperReused: !!old,
        materialAdded: attach,
        groupsAdded: added,
        suggestions: hint,
        identity: (record.evidence as { paperIdentityStatus?: string })
          ?.paperIdentityStatus,
        material: record.material ?? "metadata",
        url,
        issue,
        gap: issue && result ? deriveGap(result.manifest) : null,
        ...(candidate && { reviewCandidate: candidate }),
        ...(result?.identityCheck && { found: result.identityCheck.found }),
        details: result?.manifest,
      };
    };
    return batch ? await publish() : await locked(root, publish);
  } finally {
    if (shouldDownload) await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function ingest(
  root: string,
  sources: Source[],
  input: unknown,
  runtime: DownloadRuntime = {},
) {
  const opts = options.parse(input);
  const client = new LiteratureSourceClient(runtime);
  if (opts.folder) opts.groups = [opts.folder, ...opts.groups];
  opts.groups = [...new Set(opts.groups)];
  if (!sources.length) throw new Error("没有可导入的文件或记录");
  // Hold the writer lock per bounded local chunk. Network requests never own it.
  async function processChunk(
    start: number,
    rows: Source[],
    batch?: Awaited<ReturnType<typeof scanLibrary>>,
  ) {
    const results = [];
    for (const [offset, source] of rows.entries()) {
      const index = start + offset;
      try {
        results.push({
          index,
          label: source.label,
          ...(await one(root, source, opts, runtime, client, batch)),
        });
      } catch (error) {
        results.push({
          index,
          label: source.label,
          status: "failed",
          issue: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }
  const results = [];
  if (opts.dryRun)
    results.push(...(await processChunk(0, sources, await scanLibrary(root))));
  else if (opts.online || sources.length === 1)
    results.push(...(await processChunk(0, sources)));
  else
    for (let i = 0; i < sources.length; i += 250) {
      results.push(
        ...(await locked(root, async () =>
          processChunk(i, sources.slice(i, i + 250), await scanLibrary(root)),
        )),
      );
    }
  const warnings: string[] = [];
  let snapshot;
  if (!opts.dryRun && results.some((r) => r.status !== "failed")) {
    snapshot = await locked(root, () => syncSnapshot(root)).catch((e) => {
      warnings.push("请用 library sync 刷新索引 " + String(e));
    });
  }
  const summary: Record<string, number> = { received: results.length };
  for (const r of results) summary[r.status] = (summary[r.status] ?? 0) + 1;
  const hints = [];
  if (summary.review) hints.push("用 library check --out gaps.json 核查失败原因和合法替代线索。");
  if (!opts.dryRun && results.some(r => "materialAdded" in r && r.materialAdded))
    hints.push("新增正文请先用 library triage 明确分诊，按需选择 core、skim 或 excluded。用 dashbear-literature library triage --help 查看参数。");
  if (!opts.groups.length && !opts.folder && results.some(r => r.status !== "failed"))
    hints.push("用 --group 指定已有组，新建需 --create-group。已入库论文可用 group add 组名 --ungrouped。");
  return {
    ...(hints.length ? { next: hints } : {}),
    ok: !summary.failed && !summary.review && !warnings.length,
    root,
    dryRun: opts.dryRun,
    downloadProgress: snapshot?.downloadProgress,
    summary,
    results,
    warnings,
  };
}
