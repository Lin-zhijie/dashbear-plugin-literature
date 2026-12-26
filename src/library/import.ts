import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import { normalizeRawRecord } from "../core/literature-records.js";
import { normalizeSourceValues, type NormalizeSource } from "../domain/literature.js";
import { literatureCorpusCategoryValues, type LiteratureCorpusCategory } from "../domain/literature-corpus.js";
import { digest, within } from "./storage.js";
import { defaultLiteratureConfigPath } from "../standalone/config.js";
import { atomic, readOptional } from "./storage.js";

export const itemSchema = z.object({
  doi: z.string().nullish(),
  title: z.string().nullish(),
  arxivId: z.string().nullish(),
  pmid: z.union([z.string(), z.number()]).nullish(),
  url: z.string().nullish(),
  authors: z.array(z.string()).nullish(),
  year: z.coerce.number().nullish(),
  keywords: z.array(z.string()).nullish(),
  summary: z.string().nullish(),
  venue: z.string().nullish(),
  category: z.string().nullish(),
  surveyRound: z.number().int().min(1).max(999).nullish(),
  discoveredVia: z.string().nullish(),
  discoveredFrom: z.string().nullish(),
  discoveredInRun: z.string().nullish(),
  field_sources: z.record(z.string(), z.unknown()).optional(),
  sourcePlatforms: z.array(z.string()).nullish(),
  publicationType: z.string().nullish(),
  // 规范化书目中的失败回执也能用于只读推导，不持久化 gap。
  download_status: z.string().nullish(),
  download_error: z.string().nullish(),
  download_error_code: z.string().nullish(),
  retry_after: z.string().nullish(),
  full_text_status: z.string().nullish(),
  paper_identity_status: z.string().nullish(),
  http_status: z.number().nullish(),
  openAccessStatus: z.string().nullish(),
  abstract: z.string().nullish(),
  related: z.array(z.string()).optional(),
});
export type Metadata = z.infer<typeof itemSchema>;
export interface Source {
  data: unknown;
  file?: string;
  label?: string;
  error?: string;
}
/** 仅识别来源特征，不把已有规范书目或带 arxivId 的人工标注当作 Atom 原文。 */
function detectSource(r: Record<string, unknown>): NormalizeSource {
  if (normalizeSourceValues.some(s => s === r.source)) return r.source as NormalizeSource;
  if (r.authorships || r.primary_location) return "openalex";
  if (r.paperId || r.externalIds) return "semanticscholar";
  if (r.DOI || r["container-title"] || Array.isArray(r.title)) return "crossref";
  if (r.journal_ref || r.journalRef || r.published ||
      (r.arxiv_id && (r.updated || (r.summary && !r.field_sources && !r.schemaVersion && !r.source_platforms)))) return "arxiv";
  if (r.pmid && (r.pubDate || r.journal)) return "pubmed";
  return "generic";
}

export function normalizeItem(raw: unknown) {
  const input = z.record(z.string(), z.unknown()).parse(raw);
  const r = input.record && input.source
    ? { ...z.record(z.string(), z.unknown()).parse(input.record), source: input.source } : input;
  const source = detectSource(r);
  const rawUrl = r.url ?? r.pdf_url ?? r.sourceUrl;
  const rawId = r.arxivId ?? r.arxiv_id ?? r.arxiv_base_id;
  const { record: c } = normalizeRawRecord({ source, record: {
    ...r, arxiv_id: rawId ?? (source === "arxiv" ? r.id : undefined) ?? rawUrl,
    doi: r.doi ?? r.DOI ?? (source === "generic" ? rawUrl : undefined),
  } });
  const { doi, pubmed_id: pmid, arxiv_id: arxivId } = c;
  if (((r.doi || r.DOI) && !doi) || (rawId && !arxivId) || ((r.pmid || r.pubmed_id) && !pmid))
    throw new Error("请核对 DOI、arXiv 或 PMID");
  const value = itemSchema.parse({
    ...r, doi, pmid, arxivId, title: c.title, authors: c.authors,
    year: r.year ?? c.year, venue: r.venue ?? c.venue,
    keywords: c.keywords ?? r.keywords, abstract: c.abstract,
    summary: source === "arxiv" ? undefined : r.summary,
    field_sources: r.field_sources ?? c.field_sources,
    sourcePlatforms: r.sourcePlatforms ?? r.source_platforms ?? c.source_platforms,
    publicationType: r.publicationType ?? r.publication_type ?? c.publication_type,
    openAccessStatus: r.openAccessStatus ?? r.open_access_status ?? c.open_access_status,
    url: rawUrl ?? c.pdf_url ?? c.url,
  });
  if (value.url && !/^https?:\/\//i.test(value.url))
    throw new Error("需要 HTTP(S) 论文地址");
  let category: LiteratureCorpusCategory | null | undefined = undefined;
  if (value.category !== undefined && value.category !== null) {
    const trimmed = value.category.trim().toLowerCase();
    if (trimmed) {
      if (!(literatureCorpusCategoryValues as readonly string[]).includes(trimmed)) {
        throw new Error(
          `category 须为 ${literatureCorpusCategoryValues.join("/")} 之一（收到 ${JSON.stringify(value.category)}）；主题分层请改用 --group`,
        );
      }
      category = trimmed as LiteratureCorpusCategory;
    } else {
      category = null;
    }
  }
  return { ...value, category, title: c.title, doi: doi ?? null, pmid: pmid ?? null, arxivId: arxivId ?? null };
}
export function itemsOf(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  const v = z.record(z.string(), z.unknown()).parse(data);
  const nested = v.items ?? v.records ?? v.hits;
  return Array.isArray(nested) ? nested : [v];
}

// Parse common bibliography records, including nested braces in BibTeX values.
export function parseCollection(name: string, raw: string): unknown[] {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (/\.jsonl$/i.test(name))
    return text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      });
  if (/\.ris$/i.test(name))
    return text
      .split(/^ER\s*-/gm)
      .filter((s) => s.trim())
      .map((part) => {
        const values = (tags: string[]) =>
          part.split(/\r?\n/).flatMap((line) => {
            const m = /^([A-Z0-9]{2})\s*-\s*(.+)/.exec(line);
            return m && tags.includes(m[1]!) ? [m[2]!.trim()] : [];
          });
        return {
          title: values(["TI", "T1"])[0],
          authors: values(["AU", "A1"]),
          doi: values(["DO"])[0],
          year: values(["PY", "Y1"])[0]?.slice(0, 4),
          venue: values(["JO", "JF", "T2"])[0],
          url: values(["UR"])[0],
          keywords: values(["KW"]),
        };
      });
  if (/\.bib(tex)?$/i.test(name)) {
    const rows: unknown[] = [];
    for (const part of text.split(/^\s*@\w+\s*[{(]/m).slice(1)) {
      const fields: Record<string, string> = {};
      const field = /(\w+)\s*=\s*/g;
      for (let m = field.exec(part); m; m = field.exec(part)) {
        let i = field.lastIndex;
        const open = part[i],
          end = open === "{" ? "}" : open === '"' ? '"' : ",";
        const start = end === "," ? i : ++i;
        let depth = 1;
        for (; i < part.length; i++) {
          if (part[i] === "\\") {
            i++;
            continue;
          }
          if (part[i] === end && --depth === 0) break;
          if (open === "{" && part[i] === "{") depth++;
        }
        fields[m[1]!.toLowerCase()] = part
          .slice(start, i)
          .replace(/[{}]/g, "")
          .trim();
        field.lastIndex = i + 1;
      }
      rows.push({
        title: fields.title,
        authors: fields.author?.split(/\s+and\s+/i),
        year: fields.year,
        doi: fields.doi,
        url: fields.url,
        venue: fields.journal ?? fields.booktitle,
        keywords: fields.keywords?.split(/\s*[,;]\s*/),
      });
    }
    return rows;
  }
  return itemsOf(JSON.parse(text));
}

export async function sources(root: string, from: string): Promise<Source[]> {
  const result: Source[] = [];
  const papers = path.resolve(root, "literature", "papers");
  const start = path.resolve(from);
  async function walk(file: string) {
    const label = path.relative(path.dirname(start), file);
    try {
      const st = await fs.lstat(file);
      if (st.isSymbolicLink()) throw new Error("跳过目录联接或软链接");
      if (st.isDirectory()) {
        if (
          file === papers ||
          file === path.dirname(papers) ||
          file.startsWith(papers + path.sep)
        )
          throw new Error("目标库内已有论文请使用 library check");
        const names = await fs.readdir(file);
        if (names.includes("record.json")) {
          const rec = await within(file, "record.json");
          const pdf = names.includes("paper.pdf")
            ? await within(file, "paper.pdf")
            : undefined;
          result.push({
            label,
            data: JSON.parse(await fs.readFile(rec, "utf8")),
            ...(pdf ? { file: pdf } : {}),
          });
          return;
        }
        for (const n of names)
          if (!n.startsWith(".") && !["qa-failed", "node_modules"].includes(n))
            await walk(path.join(file, n));
      } else if (st.isFile() && /\.pdf$/i.test(file))
        result.push({ data: {}, file, label });
      else if (st.isFile() && /\.(jsonl?|ris|bib(tex)?)$/i.test(file)) {
        const rows = parseCollection(file, await fs.readFile(file, "utf8"));
        if (!rows.length) throw new Error("未识别到书目记录");
        for (const data of rows) result.push({ data, label });
      } else if (file === start) throw new Error("不支持的文件格式");
    } catch (e) {
      result.push({ data: {}, label, error: String(e) });
    }
  }
  await walk(start);
  return result;
}

const refFile = (alias: string) =>
  path.join(
    path.dirname(defaultLiteratureConfigPath()),
    "references",
    digest(alias) + ".json",
  );
export async function rememberSource(file: string, hash: string) {
  const dir = path.dirname(path.resolve(file)),
    alias = digest(dir).slice(0, 24),
    target = refFile(alias);
  const old = await readOptional(target);
  if (old !== null && JSON.parse(old) !== dir) throw new Error("来源映射冲突");
  await atomic(target, JSON.stringify(dir), old);
  return {
    kind: "reference",
    rootAlias: alias,
    relativePath: path.basename(file),
    sha256: hash,
  };
}
export async function resolveReference(material: unknown) {
  if (process.env.DASHBEAR_EXPERT_PLUGIN) throw Error("请提供本次分配的正文副本");
  const ref = z
    .object({
      rootAlias: z.string(),
      relativePath: z.string(),
      sha256: z.string(),
    })
    .parse(material);
  const raw = await readOptional(refFile(ref.rootAlias));
  if (!raw) throw new Error("引用需重新定位");
  const file = await within(JSON.parse(raw), ref.relativePath);
  // 扫描外部引用时分块计算摘要，避免并发加载整本 PDF。
  if (!(await fs.stat(file)).isFile()) throw new Error("外部原件不是普通文件");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== ref.sha256)
    throw new Error("原件已更改，请核对");
  return file;
}
