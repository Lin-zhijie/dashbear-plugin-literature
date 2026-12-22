import { bindMaterial } from "./material.js";
import { literatureCorpusCategoryValues } from "../domain/literature-corpus.js";
import { z } from "zod";
import { readingDepths } from "../core/attention.js";
import type { LiteratureReading } from "../domain/literature-corpus.js";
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
  const scan = await scanLibrary(root, { computeHashes: hash });
  const { groups } = await loadGroups(root, scan);
  const { sets, warnings } = evaluate(groups, scan.entries, children);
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
  return {
    ...scan,
    collections,
    ungrouped: [...sets.get("ungrouped")!],
    warnings,
  };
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
  const fields = annotation.parse(input);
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

/** 整批先校验目标，再逐份比对原文并原子写入。只替换显式决定，不刷新总表。 */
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
      updates.push({ key, reading, target, raw, content: json({ ...record, reading }) });
    }
    const results = [];
    for (const { key, reading, target, raw, content } of updates) {
      await atomic(target, content, raw);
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
