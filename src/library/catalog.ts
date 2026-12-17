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
    const group = editGroups(book.groups, scan.entries, input);
    if (group.kind === "manual")
      await applyGroupFolders(root, scan, book.groups, group, input, book.save);
    else await book.save();
    const warnings: string[] = [];
    await syncSnapshot(root).catch((e) =>
      warnings.push("分组已保存，索引需刷新 " + String(e)),
    );
    return { group, warnings };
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
export async function locate(root: string, key: string, file: string) {
  const { rememberSource } = await import("./import.js");
  const { digest } = await import("./storage.js");
  const hash = digest(await fs.readFile(file));
  return locked(root, async () => {
    const entry = (await scanLibrary(root)).entries.find((x) => x.key === key);
    if (!entry?.reference || entry.materialHash !== hash)
      throw new Error("引用不存在或原件摘要不匹配");
    const { target, record, raw } = await recordAt(root, entry);
    record.material = await rememberSource(file, hash);
    await atomic(target, json(record), raw);
    return { key, located: true };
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
