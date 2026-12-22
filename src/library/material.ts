import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { LiteratureCorpusEntry } from "../domain/literature-corpus.js";
import { decidePublication, validatePdfBytes, verifyPdfIdentity } from "../core/literature-download.js";
import { rememberSource } from "./import.js";
import { atomic, digest, json, within } from "./storage.js";

type RecordData = Record<string, unknown>;
type Binding = {
  root: string;
  dir: string;
  entry: LiteratureCorpusEntry | undefined;
  before: { record: RecordData; raw: string | null; target: string };
  record: RecordData;
  file: string | undefined;
  mode: "reference" | "managed" | "locate" | "attach";
  expectedHash?: string | undefined;
  /** 仅传入下载前的独立期望，不用下载后回填字段为自己作证。 */
  independent?: { title?: string; firstAuthor?: string; doi?: string; arxivId?: string };
};

const field = (v: unknown) => typeof v === "string" ? v.trim() : "";

/** 由持有库写锁的调用方进入。已建档时只信原始书目，不能用待绑定 PDF 自证身份。 */
export async function bindMaterial(input: Binding): Promise<boolean> {
  const { root, dir, entry, before, record, file, mode } = input;
  if (!file) {
    await publish(input);
    return false;
  }
  if (!(await fs.lstat(file)).isFile()) throw new Error("需要普通 PDF 文件");
  const bytes = await fs.readFile(file);
  if (!validatePdfBytes(bytes)) throw new Error("PDF 不完整");
  const hash = digest(bytes);
  if (input.expectedHash && hash !== input.expectedHash) throw new Error("来源文件已变化");
  if (mode === "locate" && !entry?.reference) throw new Error("没有外部引用");
  if (entry?.materialHash && entry.materialHash !== hash)
    throw new Error("原件摘要不匹配，拒绝绑定不同正文");
  if (entry?.files.pdf) {
    if (mode === "attach" || mode === "locate") throw new Error("已有正文，拒绝覆盖");
    const current = await within(dir, entry.pdfFile ?? "paper.pdf");
    if (digest(await fs.readFile(current)) !== hash) throw new Error("相同论文已有不同正文，保留原件");
    await publish(input);
    return false;
  }
  if (entry?.reference && !entry.materialHash) throw new Error("原件缺少摘要，无法确认同一版本");
  if (entry?.reference && mode === "reference") {
    await publish(input);
    return false;
  }

  const original: RecordData = entry ? before.record : input.independent ?? record;
  const doi = field(original.doi) || field(input.independent?.doi);
  const title = field(original.title) || field(input.independent?.title);
  const firstAuthor = field(Array.isArray(original.authors) ? original.authors[0] : undefined)
    || field(original.firstAuthor ?? original.first_author) || field(input.independent?.firstAuthor);
  const arxivId = field(original.arxivId ?? original.arxiv_id ?? original.arxiv_base_id) || field(input.independent?.arxivId);
  if (!(doi || title || arxivId)) throw new Error("缺少可独立核验的 DOI、题名或 arXiv 标识");
  const managed = mode === "attach" || mode === "managed";
  const stage = await within(root, "literature", ".staging", randomUUID());
  const pdf = managed ? path.join(stage, "paper.pdf") : file;
  if (managed) await fs.mkdir(stage, { recursive: true });
  try {
    // 先核验固定字节快照，再排他发布，避免用户原件被硬链接到库中。
    if (managed) await fs.writeFile(pdf, bytes, { flag: "wx" });
    const { pdfPath: _, ...verification } = await verifyPdfIdentity({
      pdfPath: pdf,
      expect: { ...(doi && { doi }), ...(title && { title }), ...(firstAuthor && { firstAuthor }), ...(arxivId && { arxivId }) },
    });
    if (decidePublication(verification) !== "publish")
      throw new Error("PDF 身份未通过核验 " + verification.note);
    if (digest(await fs.readFile(pdf)) !== hash) throw new Error("核验期间正文已变化");
    const evidence = { ...(record.evidence as RecordData | undefined) };
    if (entry?.reference && managed) {
      if (evidence.history !== undefined && !Array.isArray(evidence.history)) throw new Error("原有证据历史格式异常");
      evidence.history = [...(evidence.history ?? []), before.record.material];
    }
    const stat = await fs.stat(pdf);
    record.material = managed
      ? { kind: "managed", sha256: hash, size: stat.size, mtimeMs: stat.mtimeMs }
      : await rememberSource(file, hash);
    delete evidence.candidate;
    record.evidence = { ...evidence, verification, checkedAt: new Date().toISOString(), sha256: hash, paperIdentityStatus: verification.outcome };
    await publish(input, managed ? pdf : undefined);
    return true;
  } finally {
    if (managed) await fs.rm(stage, { recursive: true, force: true });
  }
}

/** 新论文整体发布。补正文先排他链接，原文比对失败只撤销自己创建的链接。 */
async function publish({ root, dir, entry, record, before }: Binding, pdf?: string) {
  if (!entry) {
    const fresh = await within(root, "literature", ".staging", randomUUID());
    await fs.mkdir(fresh, { recursive: true });
    try {
      await fs.writeFile(path.join(fresh, "record.json"), json(record), { flag: "wx" });
      if (pdf) await fs.link(pdf, path.join(fresh, "paper.pdf"));
      await fs.mkdir(path.dirname(dir), { recursive: true });
      if (await fs.lstat(dir).catch(e => {
        if (e.code !== "ENOENT") throw e;
        return null;
      })) throw new Error("目录已存在 " + dir);
      await fs.rename(fresh, dir);
    } finally {
      await fs.rm(fresh, { recursive: true, force: true });
    }
    return;
  }
  const target = path.join(dir, "paper.pdf");
  if (pdf) await fs.link(pdf, target);
  try {
    if (JSON.stringify(record) !== JSON.stringify(before.record))
      await atomic(before.target, json(record), before.raw);
  } catch (error) {
    if (pdf) {
      const [a, b] = await Promise.all([fs.lstat(pdf, { bigint: true }), fs.lstat(target, { bigint: true })]);
      if (a.ino === b.ino && a.dev === b.dev && digest(await fs.readFile(target)) === (record.material as RecordData).sha256)
        await fs.unlink(target);
    }
    throw error;
  }
}
