import {
  exportLiteratureRecords,
  formatReferences,
} from "../core/literature-export.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import type { WorkspaceScope } from "../types/plugin-contract.js";
import {
  catalog,
  mutateGroup,
  triage,
  prepareReading,
  recordAt,
  scanLibrary,
} from "../library/catalog.js";
import { suggest } from "../library/groups.js";
import { ingest } from "../library/ingest.js";
import { resolveReference, sources, type Source } from "../library/import.js";
import { watch, type FSWatcher } from "node:fs";
import { digest, within } from "../library/storage.js";
import { backgroundCatalog, inspectBackground, repairBackground } from "../library/background.js";

const sessions = new Map<
  string,
  {
    root: string;
    dir: string;
    offsets: Map<string, number>;
    timer: NodeJS.Timeout;
  }
>();
async function dispose(id: string) {
  const state = sessions.get(id);
  if (!state) return;
  clearTimeout(state.timer);
  sessions.delete(id);
  await fs.rm(state.dir, { force: true, recursive: true });
}
const scans = new Map<string, ReturnType<typeof backgroundCatalog>>();
// Short-lived snapshots only for browsing. Writes always read a fresh catalog.
const cache = new Map<
  string,
  {
    pending: ReturnType<typeof backgroundCatalog>;
    watcher: FSWatcher;
    timer: NodeJS.Timeout;
  }
>();
function invalidate(root: string) {
  const entry = cache.get(root);
  if (entry) {
    clearTimeout(entry.timer);
    entry.watcher.close();
    cache.delete(root);
  }
  scans.delete(root);
}
function observe(root: string, pending: ReturnType<typeof backgroundCatalog>) {
  try {
    const changed = () => {
      if (cache.get(root)?.pending === pending) invalidate(root);
    };
    const watcher = watch(
      path.join(root, "literature"),
      { recursive: true, persistent: false },
      changed,
    );
    watcher.on("error", changed);
    if (cache.size >= 4) invalidate(cache.keys().next().value!);
    cache.set(root, {
      pending,
      watcher,
      timer: setTimeout(changed, 30_000).unref(),
    });
  } catch {} // Empty library or unsupported filesystem.
}
export async function backgroundAction(root: string, action: string, payload: unknown) {
  if (action === "background.inspect") return inspectBackground(root);
  if (action !== "background.repair") throw new Error("未知后台操作");
  invalidate(root);
  try {
    return await repairBackground(root, payload);
  } finally {
    invalidate(root);
  }
}

export async function libraryAction(
  scope: WorkspaceScope,
  action: string,
  input: Record<string, unknown>,
) {
  const root = scope.workspaceRoot;
  if (input.scopeId !== scope.scopeId)
    throw new Error("目标工作区已变化，请重新选择");
  if (action === "library.catalog") {
    const current = scans.get(root);
    if (current) return current;
    if (!input.refresh && cache.has(root)) return cache.get(root)!.pending;
    invalidate(root);
    const pending = backgroundCatalog(root);
    // Attach only once the cold scan has finished so its reads cannot evict the snapshot.
    scans.set(root, pending);
    try {
      const result = await pending;
      if (scans.get(root) === pending) observe(root, pending);
      return result;
    } catch (e) {
      if (cache.get(root)?.pending === pending) invalidate(root);
      throw e;
    } finally {
      if (scans.get(root) === pending) scans.delete(root);
    }
  }
  if (action === "library.export") {
    const format = z
      .enum(["bibtex", "ris", "nbib", "enw", "gb7714", "apa", "ieee"])
      .parse(input.format);
    const keys = [...new Set(z.array(z.string()).min(1).parse(input.keys))];
    const scan = await scanLibrary(root);
    const entries = new Map(scan.entries.map((p) => [p.key, p]));
    const invalid = new Set(
      scan.issues
        .filter(
          (i) => i.kind === "duplicate_key" || i.kind === "record_unreadable",
        )
        .map((i) => i.key),
    );
    const records: Record<string, unknown>[] = [];
    let incomplete = 0;
    for (const key of keys) {
      const p = entries.get(key);
      if (!p || invalid.has(key))
        throw new Error("请刷新并核对论文记录 " + key);
      const record = p.files.record ? (await recordAt(root, p)).record : {};
      if (
        !p.files.record ||
        !p.name ||
        !p.keyInfo.year ||
        !p.keyInfo.authors.length ||
        (format === "nbib" && !p.keyInfo.pmid)
      )
        incomplete++;
      records.push({ ...record, title: p.name || p.key });
    }
    const content =
      format === "gb7714" || format === "apa" || format === "ieee"
        ? formatReferences(records, format)
        : exportLiteratureRecords(records, format).content;
    const ext = {
      bibtex: "bib",
      ris: "ris",
      nbib: "nbib",
      enw: "enw",
      gb7714: "txt",
      apa: "txt",
      ieee: "txt",
    }[format];
    return {
      content,
      filename: "references-" + format + "." + ext,
      incomplete,
      count: records.length,
    };
  }
  if (action === "library.reference") {
    const entry = (await scanLibrary(root)).entries.find(
      (e) => e.key === input.key,
    );
    if (!entry?.reference) throw new Error("未找到外部引用");
    const file = await resolveReference(
      (await recordAt(root, entry)).record.material,
    );
    // Return only a verified PDF, never an arbitrary client-supplied path.
    const bytes = await fs.readFile(file);
    if (
      digest(bytes) !== entry.materialHash ||
      bytes.subarray(0, 5).toString() !== "%PDF-"
    )
      throw new Error("原件不是 PDF");
    return { data: bytes.toString("base64") };
  }
  if (action === "library.suggest") {
    const scan = await catalog(root);
    const result = suggest(
      scan.collections,
      scan.entries.map((e) => ({
        title: e.name,
        summary: e.summary,
        keywords: e.keyInfo.keywords,
      })),
    );
    return {
      ...result,
      suggestions: result.suggestions.map((s) => ({
        ...s,
        key: scan.entries[s.index]!.key,
      })),
    };
  }
  invalidate(root);
  if (action === "library.triage") {
    try {
      return await triage(root, [{ key: input.key, depth: input.depth, note: input.note, run: input.run }]);
    } finally {
      invalidate(root);
    }
  }
  if (action === "library.prepare") {
    try {
      return await prepareReading(
        root,
        z.string().parse(input.key),
        z.string().parse(input.pdfPath),
      );
    } finally {
      invalidate(root);
    }
  }
  if (action === "library.group") return mutateGroup(root, input);
  if (action === "library.upload.start") {
    const id = randomUUID(),
      dir = await within(root, "literature", ".staging", id);
    await fs.mkdir(dir, { recursive: true });
    const timer = setTimeout(
      () => void dispose(id).catch(() => {}),
      30 * 60_000,
    );
    timer.unref();
    sessions.set(id, { root, dir, offsets: new Map(), timer });
    return { id };
  }
  const token = typeof input.token === "string" ? input.token : "";
  const state = sessions.get(token);
  if (token && state?.root !== root)
    throw new Error("上传已过期或目标库已切换");
  if (action === "library.upload.cancel") return dispose(token);
  if (action === "library.upload.chunk" && state) {
    const { index, name, data, offset } = z
      .object({
        index: z.number().int().nonnegative(),
        name: z.string().max(255),
        data: z.string().max(750000),
        offset: z.number().int().nonnegative(),
      })
      .parse(input);
    const ext = path.extname(name).toLowerCase();
    if (!/^\.(pdf|jsonl?|ris|bib(tex)?)$/.test(ext))
      throw new Error("文件格式不支持");
    const file = await within(state.dir, String(index) + ext);
    if ((state.offsets.get(file) ?? 0) !== offset)
      throw new Error("上传字节偏移不一致");
    const bytes = Buffer.from(data, "base64");
    await fs.writeFile(file, bytes, { flag: offset === 0 ? "wx" : "a" });
    state.offsets.set(file, offset + bytes.length);
    state.timer.refresh();
    return { accepted: bytes.length };
  }
  if (action !== "library.ingest") throw new Error("未知文献库操作");
  let rows: Source[] = [];
  try {
    if (state) {
      clearTimeout(state.timer);
      if (
        !Array.isArray(input.files) ||
        input.files.length !== state.offsets.size
      )
        throw new Error("上传文件数不符");
      for (const [file, size] of state.offsets) {
        const index = Number(path.basename(file, path.extname(file)));
        const item = z
          .object({ name: z.string(), size: z.number() })
          .parse((input.files as unknown[])[index]);
        if (size !== item.size) throw new Error("上传不完整 " + item.name);
        for (const r of await sources(root, file))
          rows.push({ ...r, label: item.name });
      }
    } else if (input.inbox === true) {
      rows = await sources(root, await within(root, "literature", "inbox"));
    } else {
      rows = z
        .array(z.record(z.string(), z.unknown()))
        .parse(input.items)
        .map((data) => ({ data }));
    }
    return await ingest(root, rows, {
      ...input,
      online: !state && !input.inbox,
      mode: input.inbox ? input.mode : "copy",
    });
  } finally {
    invalidate(root);
    if (state) await dispose(token);
  }
}
