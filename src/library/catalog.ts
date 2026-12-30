import { bindMaterial } from "./material.js";
import {
  PAPER_WORKSPACE_SUBDIRS,
  literatureCorpusCategoryValues,
  type LiteratureReading,
  type ReadingHistoryEntry,
} from "../domain/literature-corpus.js";
import { z } from "zod";
import { readingDepths } from "../core/attention.js";
import fs from "node:fs/promises";
import path from "node:path";
import {
  scanLiteratureCorpus,
  type ScanCorpusOptions,
} from "../core/literature-corpus.js";
import { syncLiteratureReadmeContent } from "../core/literature-readme.js";
import type { LiteratureCorpusScan as Scan } from "../domain/literature-corpus.js";
import {
  atomic,
  json,
  locked,
  segment,
  readOptional,
  within,
} from "./storage.js";
import { applyGroupFolders } from "./folders.js";
import {
  groupEdit,
  editGroups,
  evaluate,
  findGroup,
  loadGroups,
} from "./groups.js";
import { downloadProgress } from "./downloads.js";

export async function scanLibrary(root: string, opts: ScanCorpusOptions = {}) {
  await within(root, "literature", "papers");
  return scanLiteratureCorpus(root, opts);
}
export async function catalog(root: string, children = true, hash = false) {
  return (await catalogSnapshot(root, children, hash)).result;
}

export async function catalogSnapshot(root: string, children = true, hash = false) {
  const scan = await scanLibrary(root, { computeHashes: hash });
  const { groups, source } = await loadGroups(root, scan);
  const { sets, warnings, groupIssues } = evaluate(groups, scan.entries, children);
  const map = new Map(scan.entries.map((p) => [p.key, p]));
  for (const p of scan.entries) p.groupNames = [];
  const collections = groups.map((g) => {
    const keys = [...sets.get(g.id)!];
    // Parent totals include descendants, but paper labels show only direct paths.
    for (const k of g.kind === "manual" ? g.members : keys) {
      map
        .get(k)
        ?.groupNames?.push(g.kind === "manual" ? (g.folder ?? g.name) : g.name);
    }
    return { ...g, keys };
  });
  const result = {
    ...scan,
    collections,
    ungrouped: [...sets.get("ungrouped")!],
    warnings,
  };
  return { result, source, groupIssues };
}
export type Catalog = Awaited<ReturnType<typeof catalog>>;
export function selectGroups(scan: Catalog, ids: string[], all: boolean) {
  const sets = ids.map(
    (id) =>
      new Set(
        id === "ungrouped"
          ? scan.ungrouped
          : (scan.collections.find(
              (g) => g.id === findGroup(scan.collections, id).id,
            )?.keys ?? []),
      ),
  );
  return scan.entries.filter(
    (e) =>
      !sets.length ||
      (all ? sets.every((s) => s.has(e.key)) : sets.some((s) => s.has(e.key))),
  );
}
export async function syncSnapshot(root: string) {
  const scan = await catalog(root);
  const target = await within(root, "literature", "README.md");
  const old = await readOptional(target);
  const content = syncLiteratureReadmeContent(old ?? "", scan);
  await atomic(target, content, old);
  return {
    saved: true,
    content,
    entries: scan.counts.entries,
    downloadProgress: downloadProgress(scan.entries),
    relativePath: "literature/README.md",
  };
}
export async function mutateGroup(root: string, cmd: unknown) {
  return locked(root, async () => {
    const scan = await scanLibrary(root);
    const book = await loadGroups(root, scan);
    const input = groupEdit.parse(cmd);
    // 选择和移动共享同一份锁内快照。显式 key 合并去重，附加筛选取交集。
    if (input.action === "add") {
      const explicit = new Set(input.keys);
      const keys = new Set(scan.entries.map(p => p.key));
      for (const key of explicit) if (!keys.has(key)) throw new Error("未知论文 " + key);
      if (input.ungrouped || input.round || input.query) {
        const loose = evaluate(book.groups, scan.entries).sets.get("ungrouped")!;
        const q = input.query?.toLowerCase();
        input.keys = scan.entries.filter(p =>
          (!explicit.size || explicit.has(p.key)) &&
          (!input.ungrouped || loose.has(p.key)) &&
          (!input.round || p.provenance.surveyRound === input.round) &&
          (!q || [p.key, p.name, p.summary, p.reading?.note, p.keyInfo.doi, ...p.keyInfo.authors,
            ...p.keyInfo.keywords].join(" ").toLowerCase().includes(q))
        ).map(p => p.key);
        if (!input.keys.length) throw new Error("未匹配论文，分组未变更");
      } else input.keys = [...explicit];
      const selected = new Set(input.keys);
      if (scan.issues.some(i => i.kind === "duplicate_key" && selected.has(i.key)))
        throw new Error("选中论文存在重复 key");
    }
    const group = editGroups(book.groups, scan.entries, input);
    if (group.kind === "manual")
      await applyGroupFolders(root, scan, book.groups, group, input, book.save);
    else await book.save();
    const warnings: string[] = [];
    await syncSnapshot(root).catch((e) =>
      warnings.push("分组已保存，索引需刷新 " + String(e)),
    );
    return { group, warnings, ...(input.action === "add" ? { selected: input.keys } : {}) };
  });
}
export async function recordAt(root: string, entry: Scan["entries"][number]) {
  if (entry.looseFile)
    throw new Error("请先用 library prepare 整理论文 " + entry.key);
  const target = await within(root, entry.directory, "record.json");
  const raw = await readOptional(target);
  const record: Record<string, unknown> =
    raw === null ? {} : JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!record || typeof record !== "object" || Array.isArray(record))
    throw new Error("原记录损坏，未覆盖");
  return { target, raw, record };
}
/** 所有定向写入都拒绝重复键、散放正文和缺失记录。 */
async function existing(root: string, key: string) {
  const scan = await scanLibrary(root);
  const entry = scan.entries.find(p => p.key === key);
  if (!entry || scan.issues.some(i => i.key === key && i.kind === "duplicate_key"))
    throw new Error("论文不存在或 key 重复 " + key);
  const before = await recordAt(root, entry);
  if (before.raw === null) throw new Error("缺少 record.json");
  return { entry, before };
}

async function bindExisting(root: string, key: string, file: string, mode: "locate" | "attach") {
  return locked(root, async () => {
    const { entry, before } = await existing(root, key);
    await bindMaterial({ root, entry, before, record: { ...before.record },
      dir: path.dirname(before.target), file, mode });
    return mode === "locate" ? { key, located: true, materialState: "reference" }
      : { key, attached: true, materialState: "managed", next: "用 library list --triage untriaged 检查待分诊论文。" };
  });
}
export const locate = (root: string, key: string, file: string) => bindExisting(root, key, file, "locate");
export const attach = (root: string, key: string, file: string) => bindExisting(root, key, file, "attach");

export const annotation = z.strictObject({
  summary: z.string().trim().min(1).optional(),
  category: z.enum(literatureCorpusCategoryValues).optional(),
  keywords: z.array(z.string().trim().min(1)).min(1).optional(),
});

/** 标注只替换显式给出的三个白名单字段，保留原始证据与未知扩展字段。 */
export async function annotate(root: string, key: string, input: unknown) {
  const normalizedInput =
    input && typeof input === "object" && !Array.isArray(input) && typeof (input as { category?: unknown }).category === "string"
      ? { ...(input as Record<string, unknown>), category: ((input as { category: string }).category).trim().toLowerCase() }
      : input;
  const fields = annotation.parse(normalizedInput);
  if (!Object.keys(fields).length) throw new Error("至少提供一个标注字段");
  return locked(root, async () => {
    const { before } = await existing(root, key);
    await atomic(before.target, json({ ...before.record, ...fields }), before.raw);
    return { key, fields, next: "用 library sync 刷新索引快照。" };
  });
}

export const decision = z.strictObject({
  key: z.string().min(1),
  depth: z.enum(readingDepths),
  note: z.string().trim().min(1).optional(),
  run: z.string().trim().min(1).optional(),
});

function formatTriageLine(reading: LiteratureReading): string {
  const date = reading.decidedAt.slice(0, 10);
  const parts = [`\`${reading.depth}\``];
  if (reading.note) parts.push(reading.note);
  if (reading.decidedInRun) parts.push(`Run: \`${reading.decidedInRun}\``);
  return `- ${date} 分诊：${parts.join(" — ")}`;
}

function buildPaperReadmeTemplate(
  key: string,
  record: Record<string, unknown>,
  reading: LiteratureReading,
): string {
  const title = (typeof record.title === "string" && record.title.trim()) || key;
  const venue = typeof record.venue === "string" && record.venue.trim() ? record.venue.trim() : "";
  const year = typeof record.year === "number" && Number.isFinite(record.year) ? String(record.year) : "";
  const venueYear = [venue, year].filter(Boolean).join(" ") || "未标注";
  const doi = typeof record.doi === "string" && record.doi.trim() ? record.doi.trim() : "";
  const arxiv = typeof record.arxivId === "string" && record.arxivId.trim()
    ? record.arxivId.trim()
    : (typeof record.arxiv_id === "string" && record.arxiv_id.trim() ? record.arxiv_id.trim() : "");
  const idParts = [doi ? `DOI: ${doi}` : "", arxiv ? `arXiv: ${arxiv}` : ""].filter(Boolean).join(" · ") || "未标注";

  return [
    `# ${title}`,
    "",
    `- 论文键：\`${key}\``,
    `- 场馆/年份：${venueYear}`,
    `- 标识：${idParts}`,
    "",
    "## 课题引用与收录理由",
    "",
    "（在此记录本论文为何纳入课题、核心引用点与后续复核结论。）",
    "",
    "## 档案结构",
    "",
    "- `paper.pdf`：论文原文（只读，绝不覆盖）",
    "- `record.json`：元数据、核验证据、`readingHistory` 与 `linkedRuns`",
    "- `report-ai.md`：核心论文 AI 精读报告",
    "- `report-human.md`：人类笔记（对 AI 严格只读）",
    ...PAPER_WORKSPACE_SUBDIRS.map((s) => `- \`${s.name}/\`：${s.purpose}`),
    "",
    "## 分诊与演进记录",
    "",
    formatTriageLine(reading),
    "",
  ].join("\n");
}

function appendTriageToPaperReadme(existing: string, reading: LiteratureReading): string {
  const line = formatTriageLine(reading);
  const normalized = existing.replace(/\r\n/g, "\n");
  const headingRe = /^##\s+分诊与演进记录\s*$/m;
  const match = headingRe.exec(normalized);
  if (match) {
    const afterStart = match.index + match[0].length;
    const rest = normalized.slice(afterStart);
    const nextHeading = /\n(?=##\s+)/.exec(rest);
    if (nextHeading) {
      const insertAt = afterStart + nextHeading.index;
      const before = normalized.slice(0, insertAt).replace(/\s+$/, "");
      const after = normalized.slice(insertAt).replace(/^\n+/, "");
      return `${before}\n${line}\n\n${after}`;
    }
    return `${normalized.replace(/\s+$/, "")}\n${line}\n`;
  }
  return `${normalized.replace(/\s+$/, "")}\n\n## 分诊与演进记录\n\n${line}\n`;
}

/** 整批先校验目标，再逐份比对原文并原子写入。只替换显式决定，追加 readingHistory 并温和确保 README.md。 */
export async function triage(root: string, input: unknown) {
  const rows = z.array(decision).min(1).parse(input);
  if (new Set(rows.map(r => r.key)).size !== rows.length)
    throw new Error("同一批次不能重复分诊同一 key");
  return locked(root, async () => {
    const scan = await scanLibrary(root);
    const byKey = new Map(scan.entries.map(p => [p.key, p]));
    const duplicates = new Set(scan.issues.filter(i => i.kind === "duplicate_key").map(i => i.key));
    const decidedAt = new Date().toISOString();
    const updates = [];
    for (const { key, depth, note, run } of rows) {
      const entry = byKey.get(key);
      if (!entry || duplicates.has(key)) throw new Error("论文不存在或 key 重复 " + key);
      const { record, raw, target } = await recordAt(root, entry);
      if (raw === null) throw new Error("缺少 record.json，请先建档 " + key);
      const reading: LiteratureReading = {
        depth, decidedAt, ...(note ? { note } : {}), ...(run ? { decidedInRun: run } : {}),
      };
      const existingHistory = Array.isArray(record.readingHistory)
        ? (record.readingHistory as ReadingHistoryEntry[])
        : [];
      const historyEntry: ReadingHistoryEntry = {
        depth,
        decidedAt,
        ...(note ? { note } : {}),
        ...(run ? { decidedInRun: run } : {}),
      };
      const readingHistory = [...existingHistory, historyEntry];
      const readmeTarget = await within(root, entry.directory, "README.md");
      const dirExists = await fs.stat(path.dirname(readmeTarget)).then(s => s.isDirectory(), () => false);
      const existingReadme = dirExists ? await readOptional(readmeTarget) : null;
      const nextReadme = dirExists
        ? (existingReadme === null
            ? buildPaperReadmeTemplate(key, record, reading)
            : appendTriageToPaperReadme(existingReadme, reading))
        : null;
      updates.push({
        key,
        reading,
        target,
        raw,
        content: json({ ...record, reading, readingHistory }),
        readmeTarget,
        existingReadme,
        nextReadme,
      });
    }
    const results = [];
    for (const { key, reading, target, raw, content, readmeTarget, existingReadme, nextReadme } of updates) {
      await atomic(target, content, raw);
      if (nextReadme !== null) {
        await atomic(readmeTarget, nextReadme, existingReadme);
      }
      results.push({ key, reading });
    }
    return { updated: results.length, results };
  });
}

/** Prepare only the selected loose PDF. Never use the shared group directory for reports. */
export async function prepareReading(
  root: string,
  key: string,
  expectedFile?: string,
) {
  return locked(root, async () => {
    const scan = await scanLibrary(root);
    const paper = scan.entries.find((p) => p.key === key);
    if (
      !paper ||
      scan.issues.some((i) => i.key === key && i.kind === "duplicate_key")
    )
      throw new Error("论文不存在或 key 重复，请刷新");
    if (!paper.looseFile) {
      if (expectedFile) throw new Error("论文位置已变化，请刷新");
      return { key, directory: paper.directory, organized: false };
    }
    if (
      expectedFile &&
      expectedFile !== paper.directory + "/" + paper.looseFile
    )
      throw new Error("论文位置已变化，请刷新");
    const file = await within(root, paper.directory, paper.looseFile);
    const dir = await within(root, paper.directory, segment(key));
    await fs.mkdir(dir);
    const pdf = path.join(dir, "paper.pdf");
    const record = path.join(dir, "record.json");
    let linked = false,
      written = false;
    try {
      await fs.link(file, pdf);
      linked = true;
      await fs.writeFile(
        record,
        json({ schemaVersion: 2, key, title: paper.name }),
        { flag: "wx" },
      );
      written = true;
      await fs.unlink(file);
    } catch (error) {
      if (written) await fs.unlink(record);
      if (linked) await fs.unlink(pdf);
      await fs.rmdir(dir);
      throw error;
    }
    const warnings: string[] = [];
    await syncSnapshot(root).catch((e) =>
      warnings.push("论文已整理，索引需刷新 " + String(e)),
    );
    return {
      key,
      directory: paper.directory + "/" + key,
      organized: true,
      warnings,
    };
  });
}
