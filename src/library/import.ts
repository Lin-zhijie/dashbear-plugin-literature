import path from "node:path";
import fs from "node:fs/promises";
import { z } from "zod";
import {
  normalizeDoi,
  normalizePmid,
  parseArxivId,
} from "../domain/literature.js";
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
export function normalizeItem(raw: unknown) {
  const r = z.record(z.string(), z.unknown()).parse(raw);
  const value = itemSchema.parse({
    ...r,
    arxivId: r.arxivId ?? r.arxiv_id ?? r.arxiv_base_id,
    pmid: r.pmid ?? r.pubmed_id,
    sourcePlatforms: r.sourcePlatforms ?? r.source_platforms,
    publicationType: r.publicationType ?? r.publication_type,
    openAccessStatus: r.openAccessStatus ?? r.open_access_status,
    url: r.url ?? r.pdf_url ?? r.sourceUrl,
  });
  const doi = normalizeDoi(value.doi ?? value.url);
  const pmid = normalizePmid(value.pmid);
  const arxivId = parseArxivId(value.arxivId ?? value.url)?.normalized ?? null;
  if (
    (value.doi && !doi) ||
    (value.arxivId && !arxivId) ||
    (value.pmid && !pmid)
  )
    throw new Error("请核对 DOI、arXiv 或 PMID");
  if (value.url && !/^https?:\/\//i.test(value.url))
    throw new Error("需要 HTTP(S) 论文地址");
  return { ...value, title: value.title?.trim() || null, doi, pmid, arxivId };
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
  if (digest(await fs.readFile(file)) !== ref.sha256)
    throw new Error("原件已更改，请核对");
  return file;
}
