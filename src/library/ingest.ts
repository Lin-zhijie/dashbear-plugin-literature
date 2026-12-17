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
  downloadLiteraturePdf,
  extractPdfTextAndMetadata,
  validatePdfBytes,
  verifyPdfIdentity,
  type DownloadRuntime,
} from "../core/literature-download.js";
import { readSinglePaper } from "../core/literature-corpus.js";
import { atomic, digest, json, locked, segment, within } from "./storage.js";
import { normalizeItem, rememberSource, type Source } from "./import.js";
import { folderOf, folderParts, withFolders } from "./folders.js";
import { assign, findGroup, loadGroups, suggest } from "./groups.js";
import { recordAt, scanLibrary, syncSnapshot } from "./catalog.js";
import { isPendingDownload } from "./downloads.js";

export const options = z.object({
  mode: z.enum(["copy", "reference"]).default("reference"),
  dryRun: z.boolean().default(false),
  groups: z.array(z.string()).default([]),
  round: z.number().int().min(1).max(999).optional(),
  folder: z.string().optional(),
  online: z.boolean().default(false),
  metadataOnly: z.boolean().default(false),
  engine: z.enum(["browser", "http", "auto"]).default("auto"),
  useSystemProxy: z.boolean().default(false),
});
type Options = z.infer<typeof options>;
type Item = ReturnType<typeof normalizeItem>;
function urlFor(item: Item) {
  return (
    item.url ||
    (item.doi
      ? "https://doi.org/" + item.doi
      : item.arxivId
        ? "https://arxiv.org/pdf/" + item.arxivId
        : item.pmid
          ? "https://pubmed.ncbi.nlm.nih.gov/" + item.pmid + "/"
          : null)
  );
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

async function one(
  root: string,
  source: Source,
  opts: Options,
  runtime: DownloadRuntime,
  batch?: Awaited<ReturnType<typeof scanLibrary>>,
) {
  if (source.error) throw new Error(source.error);
  const item = normalizeItem(source.data);
  if (opts.folder) opts.folder.split("/").forEach(segment);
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
  const snapshot = batch ?? (await scanLibrary(root));
  const book = await loadGroups(root, snapshot);
  for (const id of opts.groups)
    if (findGroup(book.groups, id).kind !== "manual")
      throw new Error("只能手动加入普通组");
  const initial = match(snapshot.entries, item, local?.hash);
  const hint = suggest(book.groups, [
    {
      title: item.title,
      keywords: item.keywords ?? [],
      summary: item.summary ?? null,
      folder: source.label ?? "",
    },
  ]).suggestions[0]!.candidates;
  const url = urlFor(item);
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
  const download =
    opts.online &&
    !source.file &&
    !opts.metadataOnly &&
    (!initial || isPendingDownload(initial)) &&
    url;
  const copy = !!local && opts.mode === "copy";
  const stage = await within(root, "literature", ".staging", randomUUID());
  const tmp = path.join(stage, "paper.pdf");
  let result: DownloadLiteratureResult | undefined;
  let hash = local?.hash,
    candidate: string | undefined,
    issue: string | undefined;
  let verify =
    source.file && (expect.doi || expect.arxivId || expect.title)
      ? await verifyPdfIdentity({ pdfPath: source.file, expect })
      : undefined;
  if (verify?.outcome === "mismatch")
    throw new Error("本地 PDF 身份与指定论文不符，原件未动 " + verify.note);
  try {
    if (copy || download) await fs.mkdir(stage, { recursive: true });
    if (copy) await fs.writeFile(tmp, local!.buf, { flag: "wx" });
    if (download) {
      result = await downloadLiteraturePdf(
        {
          url: download,
          outputPath: tmp,
          expect,
          engine: opts.engine,
          useSystemProxy: opts.useSystemProxy,
          ephemeralProfile: true,
          cleanupProfile: true,
          quarantineOnMismatch: false,
        },
        runtime,
      );
      verify = result.identityCheck;
      if (
        result.path &&
        (verify?.outcome !== "verified" ||
          verify.statusDetail === "verified_by_first_author")
      ) {
        candidate = await within(
          root,
          "literature",
          "qa-failed",
          path.basename(stage),
          "candidate.pdf",
        );
        await fs.mkdir(path.dirname(candidate), { recursive: true });
        await fs.rename(tmp, candidate);
        issue = "待核对 " + (verify?.outcome ?? "unverified");
      } else if (!result.path)
        issue = result.manifest.errorMessage ?? "未取得全文";
      else hash = result.manifest.sha256 ?? digest(await fs.readFile(tmp));
    }
    const savingPdf = copy || !!(download && hash && !issue);
    const external =
      source.file && local && !copy
        ? await rememberSource(source.file, local.hash)
        : undefined;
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
      const primary = opts.groups[0]
        ? findGroup(groupBook.groups, opts.groups[0])
        : undefined;
      const folder =
        opts.folder ||
        (primary ? folderOf(groupBook.groups, primary) : undefined);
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
      if (old && hash && (old.files.pdf || old.reference)) {
        const last = old.files.pdf
          ? digest(
              await fs.readFile(await within(dir, old.pdfFile ?? "paper.pdf")),
            )
          : old.materialHash;
        if (last !== hash)
          throw new Error("相同论文已有不同正文，保留原件 " + old.directory);
      }
      const attach =
        !!hash && !old?.files.pdf && (savingPdf || !old?.reference);
      const record = { ...before.record };
      const values = {
        ...item,
        url,
        discoveredVia:
          item.discoveredVia ?? (opts.online ? "keyword" : "manual"),
        surveyRound: item.surveyRound ?? opts.round,
      };
      for (const [k, v] of Object.entries(values))
        if (v != null && record[k] == null && v !== "") record[k] = v;
      record.schemaVersion ??= 2;
      record.key ??= key;

      if (attach) {
        const stat = external ? undefined : await fs.stat(tmp);
        record.material = external ?? {
          kind: "managed",
          sha256: hash,
          size: stat?.size,
          mtimeMs: stat?.mtimeMs,
        };
      }
      if (attach || (!old?.files.pdf && !old?.reference && result)) {
        const { pdfPath: _, ...verification } = verify ?? { pdfPath: "" };
        record.evidence = {
          ...((record.evidence as object) ?? {}),
          paperIdentityStatus: verify?.outcome ?? "unverified",
          checkedAt: new Date().toISOString(),
          ...(hash ? { sha256: hash } : {}),
          verification,
          ...(result
            ? {
                downloadStatus: result.manifest.downloadStatus,
                manifest: result.manifest,
              }
            : {}),
          ...(candidate ? { candidate: path.relative(root, candidate) } : {}),
        };
      }
      if (!old) {
        const fresh = await within(
          root,
          "literature",
          ".staging",
          randomUUID(),
        );
        await fs.mkdir(fresh, { recursive: true });
        try {
          await fs.writeFile(path.join(fresh, "record.json"), json(record), {
            flag: "wx",
          });
          if (savingPdf) await fs.link(tmp, path.join(fresh, "paper.pdf"));
          await fs.mkdir(path.dirname(dir), { recursive: true });
          if (
            await fs.lstat(dir).then(
              () => true,
              (e) => {
                if (e.code === "ENOENT") return false;
                throw e;
              },
            )
          )
            throw new Error("目录已存在 " + dir);
          await fs.rename(fresh, dir);
        } finally {
          await fs.rm(fresh, { recursive: true, force: true });
        }
      } else {
        const pdf = path.join(dir, "paper.pdf");
        if (attach && savingPdf) await fs.link(tmp, pdf);
        try {
          if (JSON.stringify(record) !== JSON.stringify(before.record))
            await atomic(before.target, json(record), before.raw);
        } catch (error) {
          if (attach && savingPdf) {
            const [a, b] = await Promise.all([
              fs.lstat(tmp, { bigint: true }),
              fs.lstat(pdf, { bigint: true }),
            ]);
            if (
              a.ino === b.ino &&
              a.dev === b.dev &&
              digest(await fs.readFile(pdf)) === hash
            )
              await fs.unlink(pdf);
          }
          throw error;
        }
      }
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
            opts.groups,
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
              if (
                paper.group &&
                first.kind === "manual" &&
                folderOf(groupBook.groups, first) === paper.group
              ) {
                first.folder = paper.group;
                if (!scan.groups.some((g) => g.name === paper.group))
                  scan.groups.push({ name: paper.group, entries: 1 });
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
        groupsAdded: added,
        suggestions: hint,
        identity: (record.evidence as { paperIdentityStatus?: string })
          ?.paperIdentityStatus,
        material: record.material ?? "metadata",
        url,
        issue,
        candidate,
        details: result?.manifest,
      };
    };
    return batch ? await publish() : await locked(root, publish);
  } finally {
    if (copy || download) await fs.rm(stage, { recursive: true, force: true });
  }
}

export async function ingest(
  root: string,
  sources: Source[],
  input: unknown,
  runtime: DownloadRuntime = {},
) {
  const opts = options.parse(input);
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
          ...(await one(root, source, opts, runtime, batch)),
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
  else if ((opts.online && !opts.metadataOnly) || sources.length === 1)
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
  return {
    ok: !summary.failed && !summary.review && !warnings.length,
    root,
    dryRun: opts.dryRun,
    downloadProgress: snapshot?.downloadProgress,
    summary,
    results,
    warnings,
  };
}
