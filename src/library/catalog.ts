import fs from "node:fs/promises";
import path from "node:path";
import {
  scanLiteratureCorpus,
  type ScanCorpusOptions,
} from "../core/literature-corpus.js";
import { syncLiteratureReadmeContent } from "../core/literature-readme.js";
import type { LiteratureCorpusScan as Scan } from "../domain/literature-corpus.js";
import { atomic, json, locked, readOptional, within } from "./storage.js";
import { editGroups, evaluate, findGroup, loadGroups } from "./groups.js";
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
    for (const k of keys) map.get(k)?.groupNames?.push(g.name);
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
    const group = editGroups(book.groups, scan.entries, cmd);
    await book.save();
    const warnings: string[] = [];
    await syncSnapshot(root).catch((e) =>
      warnings.push("分组已保存，索引需刷新 " + String(e)),
    );
    return { group, warnings };
  });
}
export async function recordAt(root: string, entry: Scan["entries"][number]) {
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
