import { deriveGap } from "../domain/literature-gap.js";
import { buildAlternativeSources } from "./literature-download.js";
import { resolveReference } from "../library/import.js";
import { attention, readDecision } from "./attention.js";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  PAPER_WORKSPACE_SUBDIRS,
  materialState,
  literatureCorpusCategoryOrder,
  literatureCorpusCategoryValues,
  type LiteratureCorpusCategory,
  type LiteratureCorpusEntry,
  type LiteratureCorpusIssue,
  type LiteratureCorpusScan,
} from "../domain/literature-corpus.js";

export interface ScanCorpusOptions {
  /** 是否计算正文 sha256；默认关闭，避免每次列表都全量读盘。 */
  computeHashes?: boolean;
  /** 只看某个主题分组。 */
  group?: string;
  /** 只看某个调研轮次（正整数，如 1、2）。 */
  round?: number;
}

const PAPER_FILE = "paper.pdf";
const RECORD_FILE = "record.json";
const AI_REPORT_FILE = "report-ai.md";
const HUMAN_REPORT_FILE = "report-human.md";
const README_FILE = "README.md";
const KNOWN_FILES = [PAPER_FILE, RECORD_FILE, AI_REPORT_FILE, HUMAN_REPORT_FILE, README_FILE] as const;
const KNOWN_SUBDIRS = new Set<string>(PAPER_WORKSPACE_SUBDIRS.map((item) => item.name));

function toPosix(value: string): string {
  return value.replaceAll(path.sep, "/");
}

// Bounded metadata cache. Content writes invalidate even when size is unchanged.
const records = new Map<string, {stamp:string; value:unknown}>();
async function readRecord(file:string) {
  const s = await fs.lstat(file,{bigint:true});
  if (!s.isFile()) throw new Error("record.json 不是常规文件");
  const stamp = [s.ino,s.size,s.mtimeNs,s.ctimeNs].join(":");
  const cached = records.get(file);
  if (cached?.stamp===stamp) return cached;
  const value:unknown=JSON.parse((await fs.readFile(file,"utf8")).replace(/^\uFEFF/,""));
  if(records.size>=4096) records.delete(records.keys().next().value!);
  const result = { stamp, value };
  records.set(file, result);
  return result;
}

async function listDirs(p:string){
  return fs.readdir(p,{withFileTypes:true}).catch(error=>{
    if(error.code==="ENOENT") return [];
    throw error;
  });
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function asRelatedArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const items: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      items.push(item.trim());
    } else if (item !== null && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const candidate = asString(record.key) ?? asString(record.id) ?? asString(record.doi) ?? asString(record.arxivId);
      if (candidate !== null) items.push(candidate);
    }
  }
  return items;
}

function asPositiveRound(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 999) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const match = /^(?:r|round[\s_-]*|第\s*)?(\d{1,3})(?:\s*轮)?$/i.exec(trimmed);
    if (match?.[1]) {
      const parsed = Number(match[1]);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 999) return parsed;
    }
  }
  return null;
}

function categoryOf(value: unknown): LiteratureCorpusCategory | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return (literatureCorpusCategoryValues as readonly string[]).includes(normalized)
    ? (normalized as LiteratureCorpusCategory)
    : null;
}

/**
 * 扫描课题工作区的 literature/ 目录。
 *
 * 只读、无副作用：语料成员资格由存放位置决定（papers/ 下以论文 key 命名的目录），
 * 名称、类别、关键信息与简介来自 record.json，文件存在性、字节数与缺失项来自磁盘。
 */
export async function scanLiteratureCorpus(
  workspaceRoot: string,
  options: ScanCorpusOptions = {},
): Promise<LiteratureCorpusScan> {
  const corpusRoot = path.join(workspaceRoot, "literature");
  const papersRoot = path.join(corpusRoot, "papers");
  const issues: LiteratureCorpusIssue[] = [];
  const entries: LiteratureCorpusEntry[] = [];
  const seen = new Map<string, string>();

  const exists = await fs.stat(corpusRoot).then(stat => stat.isDirectory(), () => false);
  if (!exists) {
    return {
      corpusRoot: toPosix(corpusRoot),
      exists: false,
      counts: { entries: 0, withPdf: 0, withAiReport: 0, withHumanReport: 0, withoutRecord: 0 },
      groups: [],
      rounds: [],
      entries: [],
      issues: [],
    };
  }

  const groups: string[] = [];
  type Job = { dir: string; key: string; group: string | null; names: string[]; looseFile?: string };
  const jobs: Job[] = [],
    loose: Job[] = [];
  const queue = [papersRoot];
  for (let offset = 0; offset < queue.length; ) {
    const batch = queue.slice(offset, offset + 16);
    offset += batch.length;
    const listings = await Promise.all(batch.map(listDirs));
    for (const [i, dir] of batch.entries()) {
      const children = listings[i]!;
      const names = children.filter((n) => n.isFile()).map((n) => n.name);
      const relative = toPosix(path.relative(papersRoot, dir));
      const folders = children.filter((n) => n.isDirectory() && !n.isSymbolicLink());
      const hasOnlyKnownSubdirs =
        folders.length > 0 && folders.every((f) => KNOWN_SUBDIRS.has(f.name));
      const managed =
        relative &&
        (names.some((n) => KNOWN_FILES.some((f) => n === f && f !== PAPER_FILE)) ||
          (names.includes(PAPER_FILE) &&
            (!folders.length || hasOnlyKnownSubdirs) &&
            names.filter((n) => /\.pdf$/i.test(n)).length === 1));
      if (managed) {
        jobs.push({
          dir,
          key: path.basename(dir),
          group: toPosix(path.relative(papersRoot, path.dirname(dir))) || null,
          names,
        });
        continue;
      }
      if (relative) groups.push(relative);
      for (const child of folders) queue.push(path.join(dir, child.name));
      for (const file of names)
        if (/\.pdf$/i.test(file)) {
          const stem = file
            .slice(0, -4)
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
            .trim()
            .slice(0, 110)
            .replace(/^\.+|[. ]+$/g, "");
          loose.push({ dir, key: stem || "pdf", group: relative || null, names: [], looseFile: file });
        }
    }
  }
  // Reserve existing keys first, including empty folders. A new paper must never absorb another folder.
  const reserved = new Set(
    [...jobs.map((j) => j.key), ...groups.map((g) => path.posix.basename(g))].map((k) => k.toLowerCase()),
  );
  for (const job of loose) {
    const base = job.key;
    let suffix = 2;
    while (reserved.has(job.key.toLowerCase()) || /^(con|nul|aux|prn|lpt\d|com\d)(\.|$)/i.test(job.key))
      job.key = "pdf-" + base + "-" + suffix++;
    reserved.add(job.key.toLowerCase());
    jobs.push(job);
  }
  jobs.sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.key.localeCompare(b.key));
  const inScope = (group: string | null) =>
    !options.group || group === options.group || !!group?.startsWith(options.group + "/");
  const selected = jobs.filter((j) => inScope(j.group));
  for (let i = 0; i < selected.length; i += 16) {
    const results = await Promise.all(
      selected
        .slice(i, i + 16)
        .map((j) =>
          readPaperDirectory(
            workspaceRoot,
            j.dir,
            j.key,
            j.group,
            options,
            issues,
            seen,
            j.names,
            j.looseFile,
          ),
        ),
    );
    for (const entry of results) if (entry) entries.push(entry);
  }
  const visible = options.round === undefined
    ? entries
    : entries.filter(entry => entry.provenance.surveyRound === options.round);
  visible.sort((left, right) => {
    const leftIndex = left.category === null ? literatureCorpusCategoryOrder.length : literatureCorpusCategoryOrder.indexOf(left.category);
    const rightIndex = right.category === null ? literatureCorpusCategoryOrder.length : literatureCorpusCategoryOrder.indexOf(right.category);
    if (leftIndex !== rightIndex) return leftIndex - rightIndex;
    const leftYear = left.keyInfo.year ?? 0;
    const rightYear = right.keyInfo.year ?? 0;
    if (leftYear !== rightYear) return rightYear - leftYear;
    return left.key.localeCompare(right.key);
  });

  const groupCounts = new Map<string,number>();
  const roundCounts = new Map<number, number>();
  for (const entry of visible) {
    if (entry.group) {
      let parent = "";
      for (const part of entry.group.split("/")) {
        parent = parent ? parent + "/" + part : part;
        groupCounts.set(parent,(groupCounts.get(parent) ?? 0)+1);
      }
    }
    const r = entry.provenance.surveyRound;
    if (r !== null) roundCounts.set(r, (roundCounts.get(r) ?? 0) + 1);
  }
  const rounds = [...roundCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([round, count]) => ({ round, entries: count }));

  return {
    corpusRoot: toPosix(corpusRoot),
    exists: true,
    counts: {
      entries: visible.length,
      withPdf: visible.filter(entry => entry.files.pdf).length,
      withAiReport: visible.filter(entry => entry.files.aiReport).length,
      withHumanReport: visible.filter(entry => entry.files.humanReport).length,
      withoutRecord: visible.filter(entry => !entry.files.record).length,
    },
    groups: groups.filter(inScope).map(name => ({ name, entries: groupCounts.get(name) ?? 0 })),
    rounds,
    entries: visible,
    issues,
  };
}

export async function readSinglePaper(root:string,dir:string,key:string,group:string|null){
 const names=(await listDirs(dir)).filter(n=>n.isFile()).map(n=>n.name);
 return readPaperDirectory(root,dir,key,group,{},[],new Map(),names);
}
async function readPaperDirectory(
  workspaceRoot: string,
  paperDir: string,
  key: string,
  group: string | null,
  options: ScanCorpusOptions,
  issues: LiteratureCorpusIssue[],
  seen: Map<string, string>,
  names: string[],
  looseFile?: string,
): Promise<LiteratureCorpusEntry | undefined> {
  const relative = toPosix(path.relative(workspaceRoot, paperDir));
  const present: Record<string, boolean> = {};
  for (const name of KNOWN_FILES) present[name] = names.includes(name);
  const pdfNames = names.filter(n=>/\.pdf$/i.test(n));
  const pdfFile = !looseFile && !present[PAPER_FILE] && pdfNames.length===1 ? pdfNames[0] : undefined;
  const filename = looseFile ?? pdfFile ?? PAPER_FILE;
  if (looseFile || pdfFile) present[PAPER_FILE] = true;
  if (!KNOWN_FILES.some(name => present[name])) return undefined;

  const previous = seen.get(key);
  if (previous !== undefined) {
    issues.push({ key, kind: "duplicate_key", detail: `同一 key 同时出现在 ${previous} 与 ${relative}` });
    return undefined;
  }
  seen.set(key, relative);

  let record: Record<string, unknown> = {};
  let recordStamp: string | undefined;
  if (present[RECORD_FILE]) {
    try {
      const { value: parsed, stamp } = await readRecord(path.join(paperDir, RECORD_FILE));
      recordStamp = stamp;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) record = parsed as Record<string, unknown>;
      else issues.push({ key, kind: "record_unreadable", detail: "record.json 不是对象" });
    } catch (error) {
      issues.push({ key, kind: "record_unreadable", detail: error instanceof Error ? error.message : String(error) });
    }
  } else if (!looseFile) {
    issues.push({ key, kind: "record_missing", detail: "目录内没有 record.json，名称、类别、简介与关键信息无法提供" });
  }

  const declared = categoryOf(record.category);
  if (record.category !== undefined && record.category !== null && declared === null) {
    issues.push({ key, kind: "unknown_category", detail: `category 取值不在枚举内：${String(record.category)}` });
  }

  const missing: string[] = [];
  if (!present[RECORD_FILE]) missing.push("record.json");
  if (!present[PAPER_FILE]) missing.push(PAPER_FILE);
  if (!present[AI_REPORT_FILE]) missing.push(AI_REPORT_FILE);
  if (!present[HUMAN_REPORT_FILE]) missing.push(HUMAN_REPORT_FILE);

  const pdfStat=present[PAPER_FILE]?await fs.lstat(path.join(paperDir,filename)).catch(()=>null):null;
  const pdfBytes=pdfStat?.isFile()?pdfStat.size:null;
  const sha256 = options.computeHashes === true && pdfBytes !== null
    ? createHash("sha256").update(await fs.readFile(path.join(paperDir, filename))).digest("hex")
    : undefined;

  const evidence = record.evidence as Record<string, unknown> | undefined;
  const material=record.material as {sha256?:string;kind?:string;mtimeMs?:number;size?:number}|undefined;
  const materialHash=asString(material?.sha256??record.sha256??evidence?.sha256);
  const stale=sha256&&materialHash ? sha256!==materialHash : material?.kind==="managed"&&
    (!pdfStat||material.size!==undefined&&material.size!==pdfBytes||material.mtimeMs!==undefined&&material.mtimeMs!==pdfStat.mtimeMs);
  const prov = (record.provenance && typeof record.provenance === "object" && !Array.isArray(record.provenance))
    ? (record.provenance as Record<string, unknown>)
    : undefined;
  const reading = readDecision(record.reading);
  const entry: LiteratureCorpusEntry = {
    ...(reading ? { reading } : {}),
    key,
    group,
    directory: relative,
    ...(looseFile ? {looseFile} : {}),
    ...(pdfFile ? {pdfFile} : {}),
    name: asString(record.title) ?? looseFile?.slice(0,-4) ?? null,
    reference: (record.material as {kind?:string}|undefined)?.kind==="reference",
    materialHash,
    ...(recordStamp ? { recordStamp } : {}),
    category: declared,
    summary: asString(record.summary),
    provenance: {
      surveyRound: asPositiveRound(record.surveyRound ?? prov?.surveyRound ?? record.round),
      discoveredVia: asString(record.discoveredVia) ?? asString(prov?.discoveredVia),
      discoveredFrom: asString(record.discoveredFrom) ?? asString(prov?.discoveredFrom),
      discoveredInRun: asString(record.discoveredInRun) ?? asString(prov?.discoveredInRun),
    },
    keyInfo: {
      venue: asString(record.venue),
      year: asNumber(record.year),
      authors: asStringArray(record.authors),
      doi: asString(record.doi),
      arxivId: asString(record.arxivId ?? record.arxiv_id ?? record.arxiv_base_id),
      pmid: asString(record.pmid ?? record.pubmed_id),
      url: asString(record.url) ?? asString(record.sourceUrl),
      keywords: asStringArray(record.keywords),
      publicationType: asString(record.publicationType ?? record.publication_type),
      openAccessStatus: asString(record.openAccessStatus ?? record.open_access_status),
      sourcePlatforms: asStringArray(record.sourcePlatforms ?? record.source_platforms),
      related: asRelatedArray(record.related),
    },
    files: {
      pdf: present[PAPER_FILE] ?? false,
      record: present[RECORD_FILE] ?? false,
      aiReport: present[AI_REPORT_FILE] ?? false,
      humanReport: present[HUMAN_REPORT_FILE] ?? false,
    },
    facts: {
      pdfBytes,
      ...(sha256 === undefined ? {} : { sha256 }),
      identityStatus: stale?"unverified":asString(evidence?.paperIdentityStatus),
      downloadStatus: asString(evidence?.downloadStatus),
      reviewCandidate: asString(evidence?.candidate),
      checkedAt: asString(evidence?.checkedAt),
      missing,
    },
  };
  const reachable = entry.reference && !entry.files.pdf
    ? await resolveReference(material).then(() => true, () => false) : false;
  entry.materialState = materialState(entry.files.pdf, !!entry.reference, reachable);
  entry.attention = attention(entry);
  // 新的已核验正文优先于历史失败回执。未尝试下载的书目不虚构错误。
  const manifest = evidence?.manifest as Record<string, unknown> | undefined;
  entry.gap = entry.attention.downloadGap || entry.attention.qaPending ? deriveGap({
    outcome: evidence?.outcome ?? record.outcome,
    failureKind: manifest?.failureKind ?? evidence?.failureKind,
    errorCategory: manifest?.errorCategory ?? evidence?.errorCategory ?? record.download_error_code,
    paperIdentityStatus: entry.facts.identityStatus ?? manifest?.paperIdentityStatus ?? record.paper_identity_status,
    downloadStatus: manifest?.downloadStatus ?? entry.facts.downloadStatus ?? record.download_status,
    httpStatus: manifest?.httpStatus ?? evidence?.httpStatus ?? record.http_status,
    retryAfter: manifest?.retryAfter ?? evidence?.retryAfter ?? record.retry_after,
    publicationType: entry.keyInfo.publicationType ?? record.publication_type,
  }) : null;
  if (entry.gap) {
    const saved = Array.isArray(manifest?.alternativeSources) ? manifest.alternativeSources.filter(
      a => a && typeof a.url === "string" && /^https?:\/\//i.test(a.url) &&
        typeof a.source === "string" && typeof a.note === "string",
    ) : [];
    entry.gap.alternatives = saved.length ? saved : buildAlternativeSources(entry.keyInfo.url ?? "", null, {
      ...(entry.keyInfo.doi && { doi: entry.keyInfo.doi }),
      ...(entry.keyInfo.arxivId && { arxivId: entry.keyInfo.arxivId }),
      ...(entry.name && { title: entry.name }),
    });
  }
  return entry;
}
