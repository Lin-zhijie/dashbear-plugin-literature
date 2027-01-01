import { fontDecoder } from "./pdf-cmap.js";
import { httpCategory, type ErrorCategory } from "../domain/literature-gap.js";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { literatureTempDir, serviceProfileRoot } from "../user-data.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inflateRawSync, inflateSync } from "node:zlib";
import {
  extractFirstAuthorSurname,
  normalizeDoi,
  normalizeTitle,
  parseArxivId,
  type DownloadAlternativeSource,
  type DownloadLiteratureResult,
  type VerifyPdfEvidence,
  type VerifyPdfResult,
  type VerifyPdfStatusDetail,
} from "../domain/literature.js";
import { removePathWithoutFollowingLinks, type RemovedLink } from "./filesystem.js";
import type { FetchLike } from "./literature-sources.js";

const execFileAsync = promisify(execFile);

declare const PACKED_WORKER:string|undefined;
const defaultWorkerPath = typeof PACKED_WORKER!=="undefined"?"":fileURLToPath(
  new URL("./literature-download-worker.py", import.meta.url),
);

const SUPPLEMENTAL_RE = /supplement|\/(?:suppl|suppl_file)\/|supporting[\s_-]*(?:information|material|file)|appendix|补充材料|附录/i;

export class LiteratureDownloadError extends Error {
  readonly failureKind: "DownloadError" | "VerificationRequired";

  constructor(message: string, failureKind: "DownloadError" | "VerificationRequired" = "DownloadError") {
    super(message);
    this.name = failureKind;
    this.failureKind = failureKind;
  }
}

export function validateLiteratureUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:")
      && parsed.hostname.length > 0
      && !parsed.username
      && !parsed.password
    ) {
      parsed.hash = "";
      return parsed.href;
    }
  } catch {
    // 落入下方统一报错。
  }
  throw new LiteratureDownloadError("Provide an HTTP(S) article page, DOI URL, or PDF URL.", "DownloadError");
}

export function validatePdfBytes(buffer: Buffer): boolean {
  if (buffer.length < 10) return false;
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  const tail = buffer.subarray(Math.max(0, buffer.length - 2048));
  return tail.includes(Buffer.from("%%EOF", "latin1"));
}

export async function writePdfExclusive(
  buffer: Buffer,
  outputPath: string,
): Promise<{ path: string; bytes: number; sha256: string }> {
  if (!validatePdfBytes(buffer)) {
    throw new LiteratureDownloadError("Response is not a complete PDF; no file saved.", "DownloadError");
  }
  const resolved = path.resolve(outputPath);
  await fs.mkdir(path.dirname(resolved), { recursive: true });
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(resolved, "wx");
    await handle.writeFile(buffer);
    await handle.sync();
    await handle.close();
    handle = undefined;
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => undefined);
      await fs.unlink(resolved).catch(() => undefined);
    }
    const err = error as NodeJS.ErrnoException;
    if (err.code === "EEXIST") {
      throw new LiteratureDownloadError(`Output already exists: ${resolved}`, "DownloadError");
    }
    throw new LiteratureDownloadError(
      `Failed to save PDF: ${err instanceof Error ? err.message : String(err)}`,
      "DownloadError",
    );
  }
  return {
    path: resolved,
    bytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

function decodeHtmlAttr(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .trim();
}

function parseAttributes(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(tagText)) !== null) {
    const key = match[1]!.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = decodeHtmlAttr(rawVal);
  }
  return attrs;
}

const JS_ARTIFACT_RE = /["'+{}\\\s]|%22|%27|\$\{/;

export function extractPdfCandidatesFromHtml(html: string, baseUrl: string): string[] {
  const found = new Map<string, number>();
  let effectiveBase = baseUrl;
  const baseTagMatch = /<base\b[^>]*>/i.exec(html);
  if (baseTagMatch) {
    const attrs = parseAttributes(baseTagMatch[0]);
    if (attrs.href) {
      try {
        effectiveBase = new URL(attrs.href, baseUrl).href;
      } catch {
        // 忽略非法 base href。
      }
    }
  }

  let normalizedBaseHref = effectiveBase;
  try {
    const parsedBase = new URL(effectiveBase);
    parsedBase.hash = "";
    parsedBase.pathname = parsedBase.pathname.replace(/\/{2,}/g, "/");
    normalizedBaseHref = parsedBase.href;
  } catch {
    // 保留原值。
  }

  const add = (raw: string | undefined, priority: number, label = "", fromScript = false): void => {
    if (!raw || SUPPLEMENTAL_RE.test(`${label} ${raw}`)) return;
    const normalized = raw.replace(/\\\//g, "/").trim();
    if (!normalized) return;
    if (fromScript && JS_ARTIFACT_RE.test(normalized)) return;
    try {
      const url = new URL(normalized, effectiveBase);
      if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return;
      url.hash = "";
      url.pathname = url.pathname.replace(/\/{2,}/g, "/");
      if (url.href === normalizedBaseHref) return;
      found.set(url.href, Math.max(priority, found.get(url.href) ?? 0));
      // 出版商 URL 规范化：ACM / Wiley / Taylor & Francis 的 /doi/epdf/ 阅读器壳页 → 同步派生 /doi/pdf/ 真实 PDF 地址
      if (/\/doi\/epdf\//i.test(url.pathname)) {
        const pdfUrl = new URL(url.href);
        pdfUrl.pathname = pdfUrl.pathname.replace(/\/doi\/epdf\//i, "/doi/pdf/");
        if (pdfUrl.href !== normalizedBaseHref) {
          found.set(pdfUrl.href, Math.max(92, found.get(pdfUrl.href) ?? 0));
        }
      }
    } catch {
      // 忽略无效候选链接。
    }
  };

  const htmlWithoutScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");

  // 1. meta[name], meta[property] -> 100
  for (const match of htmlWithoutScripts.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    const key = attrs.name ?? attrs.property ?? "";
    if (/^(?:citation_pdf_url|eprints\.document_url|wkhealth_pdf_url)$/i.test(key)) {
      add(attrs.content, 100);
    }
  }

  // 2. a[href] & link[href] -> 90 / 80 / 70
  for (const match of htmlWithoutScripts.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = parseAttributes(match[1]!);
    const innerText = match[2]!.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const label = [innerText, attrs.title, attrs["aria-label"]].filter(Boolean).join(" ");
    if (/application\/pdf/i.test(attrs.type ?? "")) add(attrs.href, 90, label);
    else if (/\bpdf\b|下载全文|全文下载/i.test(label)) add(attrs.href, 80, label);
    else if (/\.pdf(?:[?#]|$)|\/e?pdf(?:[/?#]|$)/i.test(attrs.href ?? "")) add(attrs.href, 70, label);
  }
  for (const match of htmlWithoutScripts.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    const label = [attrs.title, attrs["aria-label"]].filter(Boolean).join(" ");
    if (/application\/pdf/i.test(attrs.type ?? "")) add(attrs.href, 90, label);
    else if (/\bpdf\b|下载全文|全文下载/i.test(label)) add(attrs.href, 80, label);
    else if (/\.pdf(?:[?#]|$)|\/e?pdf(?:[/?#]|$)/i.test(attrs.href ?? "")) add(attrs.href, 70, label);
  }

  // 3. iframe / embed / object -> 85
  for (const match of htmlWithoutScripts.matchAll(/<(?:iframe|embed|object)\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    const target = attrs.src ?? attrs.data;
    if (/pdf/i.test(target ?? "") || /application\/pdf/i.test(attrs.type ?? "")) {
      add(target, 85);
    }
  }

  // 4. [data-pdf-url], [data-download-url] -> 80 / 75
  for (const match of htmlWithoutScripts.matchAll(/<[a-zA-Z0-9-]+\b[^>]*\bdata-(?:pdf|download)-url\s*=[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    if (attrs["data-pdf-url"]) add(attrs["data-pdf-url"], 80);
    if (attrs["data-download-url"] && (/pdf/i.test(attrs["data-download-url"]) || /\bpdf\b/i.test(match[0]))) {
      add(attrs["data-download-url"], 75);
    }
  }

  // 5. script JSON fields (65) and raw .pdf strings (50)
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const text = match[1]!;
    for (const fieldMatch of text.matchAll(/["'](?:pdf(?:Url|Path|_url|_path)|fullTextPdf)["']\s*:\s*["']([^"']+)["']/gi)) {
      let raw = fieldMatch[1]!;
      try {
        raw = JSON.parse(`"${raw}"`) as string;
      } catch {
        // 保留原始匹配。
      }
      add(raw, 65, "", true);
    }
    for (const pdfMatch of text.matchAll(/["']((?:https?:\/\/|\/)[^"'<>\s]+\.pdf(?:\?[^"'<>\s]*)?)["']/gi)) {
      add(pdfMatch[1], 50, "", true);
    }
  }

  // 6. 轻量出版商/站点适配候选（仁和汇智/玛格泰克中文期刊 downloadpdf、IEEE arnumber、Elsevier 官方 API）
  for (const adapted of deriveSiteAdapterCandidates(effectiveBase, htmlWithoutScripts)) {
    add(adapted.url, adapted.priority);
  }

  return [...found.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([url]) => url);
}

export interface SiteAdapterCandidate {
  url: string;
  priority: number;
  adapter: string;
}

export function deriveSiteAdapterCandidates(
  pageUrl: string,
  html: string,
  env: NodeJS.ProcessEnv = process.env,
): SiteAdapterCandidate[] {
  const candidates: SiteAdapterCandidate[] = [];
  let parsed: URL;
  try {
    parsed = new URL(pageUrl);
  } catch {
    return candidates;
  }

  // 1. 仁和汇智 / 玛格泰克中文核心期刊建站群（JEIT / 自动化学报 / 电子学报 / 通信学报等）：
  //    onclick="downloadpdf('<uuid-or-id>')" → <origin>/article/exportPdf?id=<id>
  const rhhzSeen = new Set<string>();
  for (const match of html.matchAll(/\bonclick\s*=\s*["'][^"']*\bdownloadpdf\s*\(\s*['"]([^'"]+)['"]/gi)) {
    const articleId = match[1]?.trim();
    if (!articleId || rhhzSeen.has(articleId) || /["'+{}\\\s]/.test(articleId)) continue;
    rhhzSeen.add(articleId);
    candidates.push({
      url: `${parsed.origin}/article/exportPdf?id=${encodeURIComponent(articleId)}`,
      priority: 95,
      adapter: "rhhz-export-pdf",
    });
  }

  // 2. IEEE Xplore：落地页 /document/<arnumber> 或 stamp.jsp 优先直取 stampPDF/getPDF.jsp（仅 GET，避免 WAF 202 与多余壳页跳转）
  const ieeeArnumber = extractIeeeArnumberFromUrl(pageUrl);
  if (ieeeArnumber) {
    candidates.push({
      url: `https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=${ieeeArnumber}`,
      priority: 98,
      adapter: "ieee-stamp-pdf",
    });
    if (!/\/stamp\/stamp\.jsp$/i.test(parsed.pathname)) {
      candidates.push({
        url: `https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=${ieeeArnumber}`,
        priority: 95,
        adapter: "ieee-stamp",
      });
    }
  }

  // 3. Elsevier / ScienceDirect 官方 TDM API（仅在配置 ELSEVIER_API_KEY 时启用，Key 走请求头不进 URL）
  if (env.ELSEVIER_API_KEY?.trim()) {
    const piiMatch = /\/(?:science\/article|retrieve)\/pii\/([A-Za-z0-9]+)/i.exec(parsed.pathname);
    if (piiMatch?.[1] && /(?:sciencedirect\.com|elsevier\.com)$/i.test(parsed.hostname)) {
      candidates.push({
        url: `https://api.elsevier.com/content/article/pii/${piiMatch[1]}?httpAccept=application/pdf`,
        priority: 96,
        adapter: "elsevier-tdm-api",
      });
    }
  }

  return candidates;
}

export function extractIeeeArnumberFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!/(?:^|\.)ieeexplore\.ieee\.org$/i.test(parsed.hostname)) return null;
    if (/\/stampPDF\/getPDF\.jsp$/i.test(parsed.pathname)) return null;
    const docMatch = /\/(?:abstract\/)?document\/(\d+)(?:[/?#]|$)/i.exec(parsed.pathname);
    if (docMatch?.[1]) return docMatch[1];
    if (/\/stamp\/stamp\.jsp$/i.test(parsed.pathname)) {
      const ar = parsed.searchParams.get("arnumber")?.trim();
      if (ar && /^\d+$/.test(ar)) return ar;
    }
    return null;
  } catch {
    return null;
  }
}

export function isIeeeFastPathUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (/(?:^|\.)ieeexplore\.ieee\.org$/i.test(parsed.hostname)) return true;
    if (/^(?:dx\.)?doi\.org$/i.test(parsed.hostname)) {
      const decodedPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
      return /^10\.1109\//i.test(decodedPath);
    }
    return false;
  } catch {
    return false;
  }
}

export function extractPmcIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!/(?:^|\.)ncbi\.nlm\.nih\.gov$/i.test(parsed.hostname)) return null;
    const match = /\/articles\/(PMC\d+)\b/i.exec(parsed.pathname);
    return match?.[1] ? match[1].toUpperCase() : null;
  } catch {
    return null;
  }
}

async function resolvePmcOpenAccessFallbacks(
  pmcid: string,
  fetchFn: FetchLike,
): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetchFn(
      `https://pmc.ncbi.nlm.nih.gov/tools/idconv/api/v1/articles/?ids=${encodeURIComponent(pmcid)}&format=json&tool=dashbear-plugin-literature&email=research@dashbear-literature.local`,
      {
        method: "GET",
        headers: {
          "User-Agent": "DashBear-Literature/0.2",
          Accept: "application/json",
        },
        signal: controller.signal,
      },
    );
    const data = await response.json() as {
      records?: Array<{ doi?: string }>;
    };
    clearTimeout(timer);
    const doi = data.records?.[0]?.doi?.trim();
    if (!doi) return [];
    const normalized = normalizeDoi(doi);
    return normalized ? [`https://doi.org/${normalized}`] : [];
  } catch {
    clearTimeout(timer);
    return [];
  }
}

export async function resolveSystemProxyUrl(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const fromEnv = (
    env.HTTPS_PROXY
    ?? env.https_proxy
    ?? env.HTTP_PROXY
    ?? env.http_proxy
    ?? env.ALL_PROXY
    ?? env.all_proxy
    ?? ""
  ).trim();
  if (fromEnv) {
    return /^https?:\/\//i.test(fromEnv) ? fromEnv : `http://${fromEnv}`;
  }

  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "reg",
        ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
        { timeout: 3000, windowsHide: true },
      );
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(stdout);
      if (!enabled) return null;
      const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
      const rawServer = serverMatch?.[1]?.trim();
      if (!rawServer) return null;
      // 处理 "http=127.0.0.1:7890;https=127.0.0.1:7890" 或纯 "127.0.0.1:7890"
      let chosen = rawServer;
      if (rawServer.includes("=")) {
        const parts = Object.fromEntries(
          rawServer.split(";").map((entry) => {
            const eq = entry.indexOf("=");
            return eq > 0 ? [entry.slice(0, eq).trim().toLowerCase(), entry.slice(eq + 1).trim()] : ["", ""];
          }),
        );
        chosen = parts.https || parts.http || rawServer;
      }
      if (!chosen) return null;
      return /^https?:\/\//i.test(chosen) ? chosen : `http://${chosen}`;
    } catch {
      return null;
    }
  }
  return null;
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

async function createSystemProxiedFetch(proxyUrl: string): Promise<{ fetchFn: FetchLike; close: () => Promise<void> }> {
  try {
    const undici = await import("undici");
    const agent = new undici.ProxyAgent(proxyUrl);
    const wrapped: FetchLike = (input, init) => {
      const targetUrl = String(input);
      if (isLoopbackUrl(targetUrl)) {
        return fetch(input, init);
      }
      return fetch(input, { ...(init ?? {}), dispatcher: agent } as RequestInit);
    };
    return {
      fetchFn: wrapped,
      close: async () => {
        await agent.close().catch(() => undefined);
      },
    };
  } catch {
    return {
      fetchFn: (input, init) => fetch(input, init),
      close: async () => undefined,
    };
  }
}

export function extractMetaRefreshUrl(html: string, baseUrl: string): string | null {
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    if (attrs["http-equiv"]?.toLowerCase() !== "refresh" || !attrs.content) continue;
    const urlMatch = /\burl\s*=\s*['"]?([^'";\s>]+)['"]?/i.exec(attrs.content);
    if (!urlMatch?.[1]) continue;
    try {
      const target = new URL(urlMatch[1].trim(), baseUrl);
      if ((target.protocol === "http:" || target.protocol === "https:") && !target.username && !target.password) {
        target.hash = "";
        return target.href;
      }
    } catch {
      // 忽略非法 meta refresh URL。
    }
  }
  return null;
}

export function detectVerificationPageFromHtml(html: string): boolean {
  // 护栏：页面已含 PDF 元数据时不误判（防止讨论验证码的论文被误杀）。
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    if (attrs.name?.toLowerCase() === "citation_pdf_url" && attrs.content) return false;
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    if (attrs.type?.toLowerCase() === "application/pdf" && attrs.href) return false;
  }

  if (/\bwindow\._cf_chl_opt\b|\b_cf_chl_opt\b/.test(html)) return true;
  if (/<iframe\b[^>]*\bsrc\s*=\s*["'][^"']*(?:challenges\.cloudflare\.com|hcaptcha\.com|recaptcha)[^"']*["']/i.test(html)) {
    return true;
  }
  if (/<base\b[^>]*\bhref\s*=\s*["'][^"']*recaptcha\/challengepage[^"']*["']/i.test(html) || /\bRecaptchaChallengePageUi\b/.test(html)) {
    return true;
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? titleMatch[1]!.replace(/\s+/g, " ").trim() : "";
  if (
    /^(?:.*bot manager captcha|captcha(?: challenge| verification)?|just a moment|请稍候|请稍后|security verification|安全验证|checking your browser|正在检查您的浏览器|verifying your browser|making sure you'?re not a bot|attention required!?|pardon our interruption|human verification)(?:\s*[-|–—:].*|[.!…\s]*)$/i.test(title)
  ) {
    return true;
  }

  const bodyText = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (bodyText.length < 5000 && /are you a robot\?|complete the captcha|confirm you are a human|正在进行安全验证|正在检查您的浏览器/i.test(bodyText)) {
    return true;
  }
  return false;
}

export interface DownloadExpectIdentity {
  doi?: string;
  arxivId?: string;
  title?: string;
  firstAuthor?: string;
}

export interface DownloadCommand {
  url: string;
  outputPath: string;
  engine?: "auto" | "browser" | "http";
  maxCandidates?: number;
  timeoutSeconds?: number;
  ephemeralProfile?: boolean;
  cleanupProfile?: boolean;
  useSystemProxy?: boolean;
  expect?: DownloadExpectIdentity;
  quarantineOnMismatch?: boolean;
}

export interface DownloadRuntime {
  fetchFn?: FetchLike;
  pythonExecutable?: string;
  workerPath?: string;
  profileRoot?: string;
}

function classifyNetworkFailure(
  error: unknown,
  useSystemProxy: boolean,
): { errorCategory: ErrorCategory; detailMessage: string; proxyHint: string | null } {
  const errObj = error instanceof Error ? error : null;
  const causeObj = (errObj as (Error & { cause?: unknown }) | null)?.cause;
  const causeErr = causeObj instanceof Error ? causeObj : null;
  const causeCode = typeof (causeObj as { code?: unknown } | undefined)?.code === "string"
    ? String((causeObj as { code?: unknown }).code)
    : typeof (errObj as (Error & { code?: unknown }) | null)?.code === "string"
      ? String((errObj as (Error & { code?: unknown })).code)
      : "";
  const rawMessage = errObj ? errObj.message : String(error);
  const causeMessage = causeErr?.message ?? (typeof causeObj === "string" ? causeObj : "");
  const combined = `${rawMessage} ${causeMessage} ${causeCode}`.trim();
  const detailMessage = causeMessage && !rawMessage.includes(causeMessage)
    ? `${rawMessage} (${causeCode ? `${causeCode}: ` : ""}${causeMessage})`
    : causeCode && !rawMessage.includes(causeCode)
      ? `${rawMessage} (${causeCode})`
      : rawMessage;

  let errorCategory: ErrorCategory = "network_error";
  if (/ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|getaddrinfo/i.test(combined)) {
    errorCategory = "dns_resolution_failed";
  } else if (/ETIMEDOUT|AbortError|TimeoutError|UND_ERR_CONNECT_TIMEOUT|ERR_CONNECTION_TIMED_OUT|timed?\s*out/i.test(combined)) {
    errorCategory = "connection_timeout";
  } else if (/ECONNREFUSED|ECONNRESET|EPIPE|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_SOCKET/i.test(combined)) {
    errorCategory = "connection_refused_or_reset";
  } else if (/CERT_|ERR_CERT_|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|TLS|SSL/i.test(combined)) {
    errorCategory = "tls_error";
  }

  const proxyHint = !useSystemProxy && errorCategory !== "tls_error"
    ? "Direct network connection failed (useSystemProxy=false); if this host requires a proxy in your network environment, retry with useSystemProxy=true."
    : null;

  return { errorCategory, detailMessage, proxyHint };
}

function classifyErrorMessage(
  errorMessage: string | null,
  httpStatus: number | null,
  verificationBlocked: boolean,
): ErrorCategory {
  if (verificationBlocked) return "verification_required";
  const msg = errorMessage ?? "";
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return "dns_resolution_failed";
  if (/ERR_CONNECTION_TIMED_OUT|timed?\s*out|ETIMEDOUT|AbortError/i.test(msg)) return "connection_timeout";
  if (/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ECONNREFUSED|ECONNRESET/i.test(msg)) return "connection_refused_or_reset";
  if (/ERR_CERT_|CERT_|TLS|SSL/i.test(msg)) return "tls_error";
  if (/already exists/i.test(msg)) return "output_exists";
  if (/not a complete PDF|failed %PDF-/i.test(msg)) return "invalid_pdf";
  if (httpStatus !== null && httpStatus >= 400) return httpCategory(httpStatus);
  if (/No exposed PDF link/i.test(msg)) return "no_pdf_link";
  return "download_failed";
}

function extractDoiFromUrlString(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const decoded = (() => {
    try { return decodeURIComponent(rawUrl); } catch { return rawUrl; }
  })();
  const match = /\b(10\.\d{4,9}\/[^\s"'<>?#]+)/i.exec(decoded);
  return match?.[1] ? normalizeDoi(match[1]) : null;
}

export function buildAlternativeSources(
  requestedUrl: string,
  finalUrl: string | null,
  expect?: DownloadExpectIdentity,
): DownloadAlternativeSource[] {
  const alternatives: DownloadAlternativeSource[] = [];
  const seen = new Set<string>();
  const push = (source: string, url: string, note: string): void => {
    if (seen.has(url)) return;
    seen.add(url);
    alternatives.push({ source, url, note });
  };

  const arxiv = expect?.arxivId ? parseArxivId(expect.arxivId) : null;
  if (arxiv) {
    push("arxiv_pdf", `https://arxiv.org/pdf/${arxiv.normalized}.pdf`, "Direct lawful arXiv OA PDF");
    push("arxiv_abs", `https://arxiv.org/abs/${arxiv.normalized}`, "arXiv abstract & source page");
  }

  const doi = normalizeDoi(expect?.doi)
    ?? extractDoiFromUrlString(requestedUrl)
    ?? extractDoiFromUrlString(finalUrl);
  if (doi) {
    push(
      "openalex_oa_lookup",
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`,
      "Check OpenAlex best_oa_location / locations for lawful green OA or institutional repository copies",
    );
    push(
      "semanticscholar_oa_lookup",
      `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=title,openAccessPdf,externalIds`,
      "Check Semantic Scholar openAccessPdf and linked arXiv/PMC IDs",
    );
  }

  if (expect?.title?.trim()) {
    push(
      "arxiv_title_search",
      `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(`ti:"${expect.title.trim()}"`)}&max_results=5`,
      "Search arXiv for a lawful preprint version (or use literature_search(source=\"arxiv\"))",
    );
  }

  return alternatives;
}

function authorMatches(name: string, expected?: string) {
  const surname = extractFirstAuthorSurname(expected);
  return !!surname && (" " + normalizeTitle(name) + " ").includes(" " + normalizeTitle(surname) + " ");
}

// 会议版常附加项目缩写。比较完整题名，避免只靠一两个重合的通用词通过。
function titlesRoughlyCompatible(expectedTitle: string, actualTitle: string): boolean {
  const normalize = (s: string) => normalizeTitle(s.replace(/^[A-Z][A-Z\d-]{1,12}\s*[:：]\s*/, ""));
  const exp = normalize(expectedTitle), act = normalize(actualTitle);
  if (!exp || !act) return false;
  const a = exp.replace(/\s/g, ""), b = act.replace(/\s/g, "");
  if (a === b) return true;
  if (Math.min(a.length, b.length) >= 12 && Math.min(a.length,b.length) / Math.max(a.length,b.length) >= .75 &&
      (a.includes(b) || b.includes(a))) return true;
  const words = (s: string) => new Set(s.split(" ").filter(w => w.length >= 3));
  const left = words(exp), right = words(act);
  const overlap = [...left].filter(w => right.has(w)).length;
  return overlap >= 3 && overlap / Math.max(left.size, right.size) >= .8;
}

export function checkLandingPageIdentity(
  html: string,
  expect?: DownloadExpectIdentity,
): { mismatch: boolean; reason: string | null } {
  if (!expect || (!expect.doi && !expect.title && !expect.firstAuthor)) {
    return { mismatch: false, reason: null };
  }
  let citationDoi: string | null = null;
  let citationTitle: string | null = null;
  const citationAuthors: string[] = [];

  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = parseAttributes(match[0]);
    const key = (attrs.name ?? attrs.property ?? "").toLowerCase();
    const content = attrs.content?.trim();
    if (!content) continue;
    if ((key === "citation_doi" || key === "dc.identifier") && !citationDoi) {
      citationDoi = normalizeDoi(content);
    } else if ((key === "citation_title" || key === "dc.title") && !citationTitle) {
      citationTitle = content;
    } else if (key === "citation_author" || key === "dc.creator") {
      citationAuthors.push(content);
    }
  }

  const expectedDoi = normalizeDoi(expect.doi);
  if (expectedDoi && citationDoi && citationDoi !== expectedDoi) {
    return {
      mismatch: true,
      reason: `Landing page DOI (${citationDoi}) does not match expected DOI (${expectedDoi}).`,
    };
  }

  if (expect.title && citationTitle && !titlesRoughlyCompatible(expect.title, citationTitle)) {
    if (expect.firstAuthor && citationAuthors[0] && !authorMatches(citationAuthors[0], expect.firstAuthor)) {
      return {
        mismatch: true,
        reason: `Landing page title ("${citationTitle}") contradicts expected title ("${expect.title}").`,
      };
    }
  }

  return { mismatch: false, reason: null };
}

async function runHttpDownload(
  validatedUrl: string,
  outputPath: string,
  fetchFn: FetchLike,
  maxCandidates: number,
  timeoutSeconds: number,
  useSystemProxy: boolean,
  expect?: DownloadExpectIdentity,
): Promise<DownloadLiteratureResult> {
  const pending: Array<{ url: string; referer: string | null }> = [{ url: validatedUrl, referer: null }];
  const visited = new Set<string>();
  const candidatesTried: string[] = [];
  const warnings: string[] = [];
  const deadline = Date.now() + timeoutSeconds * 1000;
  let lastHttpStatus: number | null = null;
  let lastFinalUrl: string | null = validatedUrl;
  let lastContentType: string | null = null;
  let lastError = "No exposed PDF link was found.";
  let lastErrorCategory: ErrorCategory | null = null;
  let retryAfter: string | null = null;
  let verificationBlocked = false;
  const cookieJar = new Map<string, string>();

  const recordCookies = (headers: Headers): void => {
    const rawList: string[] = typeof (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie === "function"
      ? (headers as Headers & { getSetCookie: () => string[] }).getSetCookie()
      : (() => {
        const single = headers.get("set-cookie");
        return single ? [single] : [];
      })();
    for (const raw of rawList) {
      const pair = raw.split(";")[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      cookieJar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  };

  while (pending.length > 0 && visited.size < maxCandidates && Date.now() < deadline) {
    const next = pending.shift()!;
    if (visited.has(next.url)) continue;
    visited.add(next.url);
    candidatesTried.push(next.url);

    const remainingMs = Math.max(1000, deadline - Date.now());
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const buildHeaders = (targetUrl: string, refererUrl: string | null): Record<string, string> => {
        const hdrs: Record<string, string> = {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "application/pdf,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        };
        if (refererUrl) hdrs.Referer = refererUrl;
        if (cookieJar.size > 0) {
          hdrs.Cookie = [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
        }
        try {
          const parsedTarget = new URL(targetUrl);
          if (parsedTarget.hostname.toLowerCase() === "api.elsevier.com" && process.env.ELSEVIER_API_KEY?.trim()) {
            hdrs["X-ELS-APIKey"] = process.env.ELSEVIER_API_KEY.trim();
            hdrs.Accept = "application/pdf";
          }
        } catch {
          // 忽略。
        }
        return hdrs;
      };

      // 仁和汇智中文期刊 /article/exportPdf?id=<id> 采用 POST 表单直取原版 PDF
      const isRhhzExport = /\/article\/exportPdf\b/i.test(next.url);
      let response: Response;
      let currentUrl = next.url;
      let currentReferer = next.referer;

      if (isRhhzExport) {
        const parsedExport = new URL(next.url);
        const articleId = parsedExport.searchParams.get("id") ?? "";
        const postEndpoint = `${parsedExport.origin}${parsedExport.pathname}`;
        const postHeaders = buildHeaders(postEndpoint, currentReferer);
        postHeaders["Content-Type"] = "application/x-www-form-urlencoded";
        response = await fetchFn(postEndpoint, {
          method: "POST",
          headers: postHeaders,
          body: `id=${encodeURIComponent(articleId)}&language=cn`,
          redirect: "follow",
          signal: controller.signal,
        });
        recordCookies(response.headers);
        currentUrl = response.url || postEndpoint;
      } else {
        // 手动逐跳跟踪 301/302/303/307/308，确保每一跳下发的 Set-Cookie 都写入 Cookie Jar（解决 Nature/Springer 订阅页 cookies_not_supported）
        let hops = 0;
        const MAX_REDIRECT_HOPS = 10;
        while (true) {
          response = await fetchFn(currentUrl, {
            method: "GET",
            headers: buildHeaders(currentUrl, currentReferer),
            redirect: "manual",
            signal: controller.signal,
          });
          recordCookies(response.headers);
          const location = response.headers.get("location");
          if (response.status >= 300 && response.status < 400 && location && hops < MAX_REDIRECT_HOPS) {
            hops += 1;
            // 释放重定向响应体，避免连接泄漏
            await response.arrayBuffer().catch(() => undefined);
            const nextHopUrl = new URL(location, currentUrl);
            if (nextHopUrl.protocol !== "http:" && nextHopUrl.protocol !== "https:") break;
            currentReferer = currentUrl;
            currentUrl = nextHopUrl.href;
            continue;
          }
          if (response.url) currentUrl = response.url;
          break;
        }
      }

      lastHttpStatus = response.status;
      retryAfter = response.headers.get("retry-after");
      lastFinalUrl = currentUrl;
      lastContentType = response.headers.get("content-type");

      const arrayBuf = await response.arrayBuffer();
      clearTimeout(timer);
      const buffer = Buffer.from(arrayBuf);
      if (response.ok && validatePdfBytes(buffer)) {
        const saved = await writePdfExclusive(buffer, outputPath);
        return {
          path: saved.path,
          manifest: {
            downloadStatus: "downloaded",
            requestedUrl: validatedUrl,
            finalUrl: lastFinalUrl,
            httpStatus: response.status,
            contentType: lastContentType ?? "application/pdf",
            bytes: saved.bytes,
            sha256: saved.sha256,
            pdfVerificationStatus: "valid_pdf",
            paperIdentityStatus: "unverified",
            engine: "http",
            candidatesTried,
            failureKind: null,
            errorMessage: null,
            warnings,
          },
        };
      }

      const wafAction = (response.headers.get("x-amzn-waf-action") ?? "").toLowerCase();
      const isWaf202 = response.status === 202 && (buffer.length < 1024 || wafAction === "challenge" || wafAction === "captcha");
      const html = buffer.toString("utf8");
      if (isWaf202 || wafAction === "challenge" || wafAction === "captcha" || detectVerificationPageFromHtml(html)) {
        // IEEE Xplore 落地页（/document/<arnumber>）常返回 AWS WAF HTTP 202，
        // 但其官方直出 PDF 端点 stampPDF/getPDF.jsp 在机构 IP 下可直接 GET 获取（不绕过任何验证码）。
        const ieeeArnumber = extractIeeeArnumberFromUrl(lastFinalUrl);
        if (ieeeArnumber) {
          const directPdfUrl = `https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=${ieeeArnumber}`;
          if (!visited.has(directPdfUrl)) {
            pending.unshift({ url: directPdfUrl, referer: lastFinalUrl });
            continue;
          }
        }
        verificationBlocked = true;
        const host = (() => {
          try { return new URL(lastFinalUrl).hostname; } catch { return "target host"; }
        })();
        lastError = isWaf202
          ? `Website WAF challenge (HTTP 202) required at ${host}; no PDF saved.`
          : `Website verification still required at ${host}; no PDF saved.`;
        break;
      }

      if (response.status >= 400) {
        lastError = `HTTP ${response.status}; access or verification may be required.`;
        lastErrorCategory = httpCategory(response.status);
        if ([401, 402, 403, 429].includes(response.status)) break;
        continue;
      }

      if ((lastContentType ?? "").toLowerCase().includes("pdf") && !validatePdfBytes(buffer)) {
        lastError = "Response claimed application/pdf but failed %PDF-/%%EOF validation; no file saved.";
        lastErrorCategory = "invalid_pdf";
        continue;
      }

      const precheck = checkLandingPageIdentity(html, expect);
      if (precheck.mismatch) {
        return {
          path: null,
          manifest: {
            downloadStatus: "failed",
            requestedUrl: validatedUrl,
            finalUrl: lastFinalUrl,
            httpStatus: response.status,
            contentType: lastContentType,
            bytes: null,
            sha256: null,
            pdfVerificationStatus: "invalid_or_missing",
            paperIdentityStatus: "contradicted",
            engine: "http",
            candidatesTried,
            failureKind: "DownloadError",
            errorCategory: "identity_mismatch_precheck",
            errorMessage: `Aborted before download: ${precheck.reason}`,
            warnings,
          },
        };
      }

      const discovered = extractPdfCandidatesFromHtml(html, lastFinalUrl);
      if (discovered.length === 0) {
        const metaRefresh = extractMetaRefreshUrl(html, lastFinalUrl);
        if (metaRefresh && !visited.has(metaRefresh)) {
          pending.push({ url: metaRefresh, referer: lastFinalUrl });
        }
      }
      for (const link of discovered) {
        if (!visited.has(link)) pending.push({ url: link, referer: lastFinalUrl });
      }
    } catch (error) {
      clearTimeout(timer);
      if (error instanceof LiteratureDownloadError) {
        return {
          path: null,
          manifest: {
            downloadStatus: error.failureKind === "VerificationRequired" ? "verification_required" : "failed",
            requestedUrl: validatedUrl,
            finalUrl: lastFinalUrl,
            httpStatus: lastHttpStatus,
            contentType: lastContentType,
            bytes: null,
            sha256: null,
            pdfVerificationStatus: "invalid_or_missing",
            paperIdentityStatus: "unverified",
            engine: "http",
            candidatesTried,
            failureKind: error.failureKind,
            errorCategory: classifyErrorMessage(error.message, lastHttpStatus, error.failureKind === "VerificationRequired"),
            errorMessage: error.message,
            warnings,
          },
        };
      }
      const net = classifyNetworkFailure(error, useSystemProxy);
      lastError = net.detailMessage;
      lastErrorCategory = net.errorCategory;
      if (net.proxyHint && !warnings.includes(net.proxyHint)) {
        warnings.push(net.proxyHint);
      }
    }
  }

  const finalErrorCategory = verificationBlocked
    ? "verification_required"
    : lastErrorCategory ?? classifyErrorMessage(lastError, lastHttpStatus, false);

  return {
    path: null,
    manifest: {
      downloadStatus: verificationBlocked ? "verification_required" : "failed",
      requestedUrl: validatedUrl,
      finalUrl: lastFinalUrl,
      httpStatus: lastHttpStatus,
      contentType: lastContentType,
      bytes: null,
      sha256: null,
      pdfVerificationStatus: "invalid_or_missing",
      paperIdentityStatus: "unverified",
      engine: "http",
      candidatesTried,
      failureKind: verificationBlocked ? "VerificationRequired" : "DownloadError",
      errorCategory: finalErrorCategory,
      retryAfter,
      errorMessage: verificationBlocked
        ? lastError
        : `PDF not downloaded (${finalErrorCategory}): ${lastError}`,
      warnings,
    },
  };
}

export async function downloadLiteraturePdf(
  command: DownloadCommand,
  runtime: DownloadRuntime = {},
): Promise<DownloadLiteratureResult> {
  let validatedUrl: string;
  try {
    validatedUrl = validateLiteratureUrl(command.url);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      path: null,
      manifest: {
        downloadStatus: "failed",
        requestedUrl: command.url,
        finalUrl: null,
        httpStatus: null,
        contentType: null,
        bytes: null,
        sha256: null,
        pdfVerificationStatus: "invalid_or_missing",
        paperIdentityStatus: "unverified",
        engine: command.engine === "http" ? "http" : "browser",
        candidatesTried: [],
        failureKind: "DownloadError",
        errorMessage: message,
        warnings: [],
      },
    };
  }

  const destination = path.resolve(command.outputPath);
  const exists = await fs.access(destination).then(() => true).catch(() => false);
  if (exists) {
    return {
      path: null,
      manifest: {
        downloadStatus: "failed",
        requestedUrl: validatedUrl,
        finalUrl: null,
        httpStatus: null,
        contentType: null,
        bytes: null,
        sha256: null,
        pdfVerificationStatus: "invalid_or_missing",
        paperIdentityStatus: "unverified",
        engine: command.engine === "http" ? "http" : "browser",
        candidatesTried: [],
        failureKind: "DownloadError",
        errorCategory: "output_exists",
        errorMessage: `Output already exists: ${destination}`,
        warnings: [],
      },
    };
  }

  const maxCandidates = Math.max(1, Math.min(command.maxCandidates ?? 10, 20));
  const timeoutSeconds = Math.max(5, Math.min(command.timeoutSeconds ?? 120, 300));
  const engine = command.engine ?? "auto";
  const useSystemProxy = command.useSystemProxy ?? false;

  let fetchFn: FetchLike = runtime.fetchFn ?? ((input, init) => fetch(input, init));
  let closeProxy: (() => Promise<void>) | null = null;
  if (useSystemProxy && !runtime.fetchFn) {
    const proxyUrl = await resolveSystemProxyUrl();
    if (proxyUrl) {
      const proxied = await createSystemProxiedFetch(proxyUrl);
      fetchFn = proxied.fetchFn;
      closeProxy = proxied.close;
    }
  }

  // 有身份约束的下载只先写同卷临时目录，核验通过后排他发布。
  const hasExpect = command.expect !== undefined;
  let stage: string | undefined;
  let resolvedOutput = destination;
  const runSingleAttempt = async (targetUrl: string): Promise<DownloadLiteratureResult> => {
    if (engine === "http") {
      return runHttpDownload(targetUrl, resolvedOutput, fetchFn, maxCandidates, timeoutSeconds, useSystemProxy, command.expect);
    }

    // auto 模式下对 IEEE DOI / ieeexplore URL 优先尝试纯 HTTP 快路径（302 提取 arnumber 直取 stampPDF/getPDF.jsp），
    // 校园网直连通常 1-2s 完成，失败时平滑回退到浏览器引擎。
    if (engine === "auto" && isIeeeFastPathUrl(targetUrl)) {
      const httpFast = await runHttpDownload(
        targetUrl,
        resolvedOutput,
        fetchFn,
        maxCandidates,
        Math.min(timeoutSeconds, 30),
        useSystemProxy,
        command.expect,
      );
      if (httpFast.manifest.downloadStatus === "downloaded") {
        return httpFast;
      }
    }

    let workerPath = runtime.workerPath ?? defaultWorkerPath;
    let packedDir:string|undefined;
    const pythonExecutable = runtime.pythonExecutable ?? "python";
    const useEphemeral = command.ephemeralProfile ?? false;
    const tmp = literatureTempDir();
    const profileDir = useEphemeral
      ? path.join(tmp, `ephemeral-${randomUUID()}`)
      : path.join(runtime.profileRoot ?? serviceProfileRoot(), "persistent");

    let cleanedLinks: RemovedLink[] = [];
    const cleanupDir = async (dir: string): Promise<void> => {
      cleanedLinks = [...cleanedLinks, ...(await removePathWithoutFollowingLinks(dir))];
    };

    try {
      if(!workerPath&&typeof PACKED_WORKER!=="undefined"){
        packedDir=await fs.mkdtemp(path.join(tmp,"dashlit-worker-"));
        workerPath=path.join(packedDir,"download.py");
        await fs.writeFile(workerPath,PACKED_WORKER,{flag:"wx"});
      }
      const workerArgs = [
        workerPath,
        "--url", targetUrl,
        "--output", resolvedOutput,
        "--profile-dir", profileDir,
        "--max-candidates", String(maxCandidates),
        "--timeout-seconds", String(timeoutSeconds),
      ];
      if (useSystemProxy) {
        workerArgs.push("--use-system-proxy");
      }
      const { stdout } = await execFileAsync(
        pythonExecutable,
        workerArgs,
        {
          env: { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp },
          timeout: (timeoutSeconds + 30) * 1000,
          maxBuffer: 4 * 1024 * 1024,
          windowsHide: true,
        },
      );
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      const lastLine = lines.at(-1) ?? "";
      const payload = JSON.parse(lastLine) as {
        ok: boolean;
        path?: string;
        bytes?: number;
        sha256?: string;
        finalUrl?: string;
        httpStatus?: number | null;
        contentType?: string | null;
        candidatesTried?: string[];
        failureKind?: "VerificationRequired" | "DownloadError";
        errorMessage?: string;
      };

      if (!payload.ok && engine === "auto" && payload.errorMessage?.includes("Playwright for Python is not installed")) {
        const fallback = await runHttpDownload(targetUrl, resolvedOutput, fetchFn, maxCandidates, timeoutSeconds, useSystemProxy, command.expect);
        fallback.manifest.warnings.push("Playwright unavailable; fell back to pure-HTTP download engine.");
        return fallback;
      }

      if (payload.ok && payload.path) {
        return {
          path: payload.path,
          manifest: {
            downloadStatus: "downloaded",
            requestedUrl: validatedUrl,
            finalUrl: payload.finalUrl ?? targetUrl,
            httpStatus: payload.httpStatus ?? 200,
            contentType: payload.contentType ?? "application/pdf",
            bytes: payload.bytes ?? null,
            sha256: payload.sha256 ?? null,
            pdfVerificationStatus: "valid_pdf",
            paperIdentityStatus: "unverified",
            engine: "browser",
            candidatesTried: payload.candidatesTried ?? [targetUrl],
            failureKind: null,
            errorMessage: null,
            warnings: [],
          },
          ...(cleanedLinks.length > 0 ? { cleanedLinks } : {}),
        };
      }

      const failureKind = payload.failureKind ?? "DownloadError";
      const browserErrorCategory = classifyErrorMessage(
        payload.errorMessage ?? null,
        payload.httpStatus ?? null,
        failureKind === "VerificationRequired",
      );
      const browserWarnings: string[] = [];
      if (
        !useSystemProxy
        && ["dns_resolution_failed", "connection_timeout", "connection_refused_or_reset"].includes(browserErrorCategory)
      ) {
        browserWarnings.push(
          "Direct network connection failed (useSystemProxy=false); if this host requires a proxy in your network environment, retry with useSystemProxy=true.",
        );
      }
      return {
        path: null,
        manifest: {
          downloadStatus: failureKind === "VerificationRequired" ? "verification_required" : "failed",
          requestedUrl: validatedUrl,
          finalUrl: payload.finalUrl ?? targetUrl,
          httpStatus: payload.httpStatus ?? null,
          contentType: payload.contentType ?? null,
          bytes: null,
          sha256: null,
          pdfVerificationStatus: "invalid_or_missing",
          paperIdentityStatus: "unverified",
          engine: "browser",
          candidatesTried: payload.candidatesTried ?? [targetUrl],
          failureKind,
          errorCategory: browserErrorCategory,
          errorMessage: payload.errorMessage ?? "Browser download failed.",
          warnings: browserWarnings,
        },
        ...(cleanedLinks.length > 0 ? { cleanedLinks } : {}),
      };
    } catch (error) {
      if (engine === "auto") {
        const fallback = await runHttpDownload(targetUrl, resolvedOutput, fetchFn, maxCandidates, timeoutSeconds, useSystemProxy, command.expect);
        fallback.manifest.warnings.push(
          `Browser worker unavailable (${error instanceof Error ? error.message : String(error)}); fell back to pure-HTTP engine.`,
        );
        return fallback;
      }
      return {
        path: null,
        manifest: {
          downloadStatus: "failed",
          requestedUrl: validatedUrl,
          finalUrl: null,
          httpStatus: null,
          contentType: null,
          bytes: null,
          sha256: null,
          pdfVerificationStatus: "invalid_or_missing",
          paperIdentityStatus: "unverified",
          engine: "browser",
          candidatesTried: [],
          failureKind: "DownloadError",
          errorCategory: "browser_worker_failed",
          errorMessage: `Browser worker execution failed: ${error instanceof Error ? error.message : String(error)}`,
          warnings: [],
        },
      };
    } finally {
      if(packedDir)await fs.rm(packedDir,{recursive:true,force:true});
      if (useEphemeral || command.cleanupProfile) {
        await cleanupDir(profileDir).catch(() => undefined);
      }
    }
  };

  const finalizeResult = async (result: DownloadLiteratureResult): Promise<DownloadLiteratureResult> => {
    if (result.manifest.downloadStatus === "downloaded" && result.path && hasExpect && command.expect) {
      const identityCheck = await verifyPdfIdentity({
        pdfPath: resolvedOutput,
        expect: command.expect,
      });
      result.identityCheck = identityCheck;
      result.manifest.paperIdentityStatus = identityCheck.outcome;
      const decision = decidePublication(identityCheck);
      if (decision === "publish") {
        // 核验过程中若有人先写入目标，排他链接会失败，绝不替换已有正文。
        await fs.link(resolvedOutput, destination);
        result.path = destination;
        identityCheck.pdfPath = destination;
        return result;
      }
      result.path = null;
      result.manifest.downloadStatus = "failed";
      result.manifest.failureKind = "DownloadError";
      if (decision === "review") {
        const candidate = destination + "." + randomUUID() + ".review";
        await fs.link(resolvedOutput, candidate);
        result.quarantinedPath = identityCheck.pdfPath = candidate;
        result.manifest.errorCategory = "identity_unconfirmed";
        result.manifest.errorMessage = "候选 PDF 待复核，未发布正文。 " + identityCheck.note;
      } else {
        result.manifest.errorCategory = "identity_mismatch";
        result.manifest.errorMessage = "正文未通过身份核验，未保存文件。 " + identityCheck.note;
      }
    }
    if (result.manifest.downloadStatus !== "downloaded") {
      const alternatives = buildAlternativeSources(validatedUrl, result.manifest.finalUrl, command.expect);
      if (alternatives.length > 0) {
        result.manifest.alternativeSources = alternatives;
      }
    }
    return result;
  };

  try {
    if (hasExpect) {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      stage = await fs.mkdtemp(path.join(path.dirname(destination), ".verify-"));
      resolvedOutput = path.join(stage, "paper.pdf");
    }
    const primary = await runSingleAttempt(validatedUrl);
    if (primary.manifest.downloadStatus === "downloaded") {
      return await finalizeResult(primary);
    }

    // PMC 合规 OA 回退：若 PMC 网页触发验证，通过 NCBI 官方 idconv 解析原始开放出版商 DOI 再尝试（不绕过验证码）
    const pmcId = extractPmcIdFromUrl(validatedUrl);
    if (pmcId && primary.manifest.downloadStatus === "verification_required") {
      const fallbackUrls = await resolvePmcOpenAccessFallbacks(pmcId, fetchFn);
      for (const fallbackUrl of fallbackUrls) {
        const retry = await runSingleAttempt(fallbackUrl);
        if (retry.manifest.downloadStatus === "downloaded") {
          retry.manifest.requestedUrl = validatedUrl;
          retry.manifest.candidatesTried = [...primary.manifest.candidatesTried, ...retry.manifest.candidatesTried];
          retry.manifest.warnings.push(`PMC web page required verification; downloaded open-access copy via official DOI (${fallbackUrl}).`);
          return await finalizeResult(retry);
        }
        primary.manifest.warnings.push(`Attempted PMC official DOI fallback (${fallbackUrl}): ${retry.manifest.errorMessage ?? retry.manifest.downloadStatus}`);
      }
    }

    return await finalizeResult(primary);
  } finally {
    if (stage) await fs.rm(stage, { recursive: true, force: true });
    if (closeProxy) {
      await closeProxy();
    }
  }
}

// ---------- PDF Identity Verification (literature_verify_pdf) ----------

function cleanPdfDecodedText(raw: string): string {
  let text = raw;
  // 防御 UTF-16BE / UTF-16LE BOM 被按 latin1 误解为 "þÿ..." 或 "ÿþ..."
  if (text.length >= 2 && text.charCodeAt(0) === 0xfe && text.charCodeAt(1) === 0xff) {
    let redecoded = "";
    for (let i = 2; i + 1 < text.length; i += 2) {
      redecoded += String.fromCharCode(((text.charCodeAt(i) & 0xff) << 8) | (text.charCodeAt(i + 1) & 0xff));
    }
    text = redecoded;
  } else if (text.length >= 2 && text.charCodeAt(0) === 0xff && text.charCodeAt(1) === 0xfe) {
    let redecoded = "";
    for (let i = 2; i + 1 < text.length; i += 2) {
      redecoded += String.fromCharCode((text.charCodeAt(i) & 0xff) | ((text.charCodeAt(i + 1) & 0xff) << 8));
    }
    text = redecoded;
  }
  return text
    .replace(/[\uFEFF\uFFFE\u0000]/g, "")
    .replace(/\uFB00/g, "ff")
    .replace(/\uFB01/g, "fi")
    .replace(/\uFB02/g, "fl")
    .replace(/\uFB03/g, "ffi")
    .replace(/\uFB04/g, "ffl")
    .replace(/[\uFB05\uFB06]/g, "st")
    // LaTeX Computer Modern / OT1 / T1 / WinAnsi 单字节连字修复（仅在字母上下文或词首替换）
    .replace(/(?<=[A-Za-z-])[\u0002\u000c\u001b\u001e\u00DE](?=[A-Za-z])/g, "fi")
    .replace(/(?<![A-Za-z])[\u0002\u000c\u001b\u001e](?=[a-z]{2,})/g, "fi")
    .replace(/(?<=[A-Za-z-])[\u0003\u000d\u001c\u001f](?=[A-Za-z])/g, "fl")
    .replace(/(?<![A-Za-z])[\u0003\u000d\u001c\u001f](?=[a-z]{2,})/g, "fl")
    .replace(/(?<=[A-Za-z-])[\u000b\u001a](?=[A-Za-z])/g, "ff")
    .replace(/(?<=[A-Za-z-])[\u000e\u001d](?=[A-Za-z])/g, "ffi")
    .replace(/(?<=[A-Za-z-])\u000f(?=[A-Za-z])/g, "ffl")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
}

function decodePdfByteBufferRaw(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let result = "";
    for (let i = 2; i + 1 < buf.length; i += 2) {
      result += String.fromCharCode((buf[i]! << 8) | buf[i + 1]!);
    }
    return result;
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    let result = "";
    for (let i = 2; i + 1 < buf.length; i += 2) {
      result += String.fromCharCode(buf[i]! | (buf[i + 1]! << 8));
    }
    return result;
  }
  return buf.toString("latin1");
}

function decodePdfByteBuffer(buf: Buffer): string {
  return cleanPdfDecodedText(decodePdfByteBufferRaw(buf));
}

export function decodeAscii85(input: Buffer): Buffer {
  const out: number[] = [];
  let group: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch <= 0x20) continue; // whitespace
    if (ch === 0x7e && input[i + 1] === 0x3e) break; // ~>
    if (ch === 0x7a && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    if (ch < 33 || ch > 117) continue;
    group.push(ch - 33);
    if (group.length === 5) {
      let value = 0;
      for (const digit of group) value = value * 85 + digit;
      out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
      group = [];
    }
  }
  if (group.length > 1) {
    const count = group.length;
    while (group.length < 5) group.push(84);
    let value = 0;
    for (const digit of group) value = value * 85 + digit;
    const bytes = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
    for (let i = 0; i < count - 1; i += 1) out.push(bytes[i]!);
  }
  return Buffer.from(out);
}

export function decodePdfLzw(input: Buffer, earlyChange = 1): Buffer {
  const CLEAR_CODE = 256;
  const EOD_CODE = 257;
  const out: number[] = [];
  let bitPos = 0;
  const totalBits = input.length * 8;

  const readBits = (width: number): number => {
    if (bitPos + width > totalBits) return EOD_CODE;
    let code = 0;
    for (let i = 0; i < width; i += 1) {
      const byteIdx = bitPos >> 3;
      const bitIdx = 7 - (bitPos & 7);
      code = (code << 1) | ((input[byteIdx]! >> bitIdx) & 1);
      bitPos += 1;
    }
    return code;
  };

  let dict: number[][] = [];
  let codeSize = 9;
  const resetDict = (): void => {
    dict = Array.from({ length: 258 }, (_, i) => (i < 256 ? [i] : []));
    codeSize = 9;
  };
  resetDict();

  let prev: number[] | null = null;
  while (bitPos < totalBits && out.length < 2_000_000) {
    const code = readBits(codeSize);
    if (code === EOD_CODE) break;
    if (code === CLEAR_CODE) {
      resetDict();
      prev = null;
      continue;
    }
    let entry: number[];
    if (code < dict.length && dict[code]!.length > 0) {
      entry = dict[code]!;
    } else if (code === dict.length && prev && prev.length > 0) {
      entry = [...prev, prev[0]!];
    } else {
      break;
    }
    for (const b of entry) out.push(b);
    if (prev && dict.length < 4096) {
      dict.push([...prev, entry[0]!]);
      const nextLimit = dict.length + earlyChange;
      if (nextLimit === 512 && codeSize === 9) codeSize = 10;
      else if (nextLimit === 1024 && codeSize === 10) codeSize = 11;
      else if (nextLimit === 2048 && codeSize === 11) codeSize = 12;
    }
    prev = entry;
  }
  return Buffer.from(out);
}

function parseStreamFilters(headerContext: string): string[] {
  const arrMatch = /\/Filter\s*\[([^\]]+)\]/s.exec(headerContext);
  if (arrMatch?.[1]) {
    return [...arrMatch[1].matchAll(/\/([A-Za-z0-9]+)/g)].map(m => m[1]!);
  }
  const singleMatch = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(headerContext);
  return singleMatch?.[1] ? [singleMatch[1]] : [];
}

function applyStreamFilters(rawStream: Buffer, headerContext: string): Buffer | null {
  const filters = parseStreamFilters(headerContext);
  let current = rawStream;
  for (const filter of filters) {
    if (filter === "ASCII85Decode" || filter === "A85") {
      current = decodeAscii85(current);
    } else if (filter === "FlateDecode" || filter === "Fl") {
      try {
        current = inflateSync(current);
      } catch {
        try {
          current = inflateRawSync(current);
        } catch {
          return null;
        }
      }
    } else if (filter === "LZWDecode" || filter === "LZW") {
      const earlyMatch = /\/EarlyChange\s+(\d+)/.exec(headerContext);
      const earlyChange = earlyMatch?.[1] === "0" ? 0 : 1;
      current = decodePdfLzw(current, earlyChange);
    } else if (filter === "DCTDecode" || filter === "JPXDecode" || filter === "CCITTFaxDecode" || filter === "JBIG2Decode") {
      return null;
    }
  }
  return current;
}

function decodePdfLiteralStringRaw(raw: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch !== "\\") {
      bytes.push(raw.charCodeAt(i) & 0xff);
      continue;
    }
    i += 1;
    if (i >= raw.length) break;
    const next = raw[i]!;
    if (next === "n") bytes.push(0x0a);
    else if (next === "r") bytes.push(0x0d);
    else if (next === "t") bytes.push(0x09);
    else if (next === "b") bytes.push(0x08);
    else if (next === "f") bytes.push(0x0c);
    else if (next === "(" || next === ")" || next === "\\") bytes.push(next.charCodeAt(0));
    else if (next === "\r") {
      if (raw[i + 1] === "\n") i += 1;
    } else if (next === "\n") {
      // 行续接，忽略。
    } else if (/[0-7]/.test(next)) {
      let octal = next;
      for (let k = 0; k < 2 && i + 1 < raw.length && /[0-7]/.test(raw[i + 1]!); k += 1) {
        i += 1;
        octal += raw[i]!;
      }
      bytes.push(parseInt(octal, 8) & 0xff);
    } else {
      bytes.push(next.charCodeAt(0) & 0xff);
    }
  }
  return decodePdfByteBufferRaw(Buffer.from(bytes));
}

function decodePdfLiteralString(raw: string): string {
  return cleanPdfDecodedText(decodePdfLiteralStringRaw(raw));
}

function decodePdfHexStringRaw(hex: string): string {
  const cleaned = hex.replace(/\s+/g, "");
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  return decodePdfByteBufferRaw(Buffer.from(padded, "hex"));
}

function decodePdfHexString(hex: string): string {
  return cleanPdfDecodedText(decodePdfHexStringRaw(hex));
}

function extractTextFromPdfContentStream(streamText: string, decode: (font: string, hex: string) => string | null): string {
  const hasPositionOps = /\b(?:Tm|Td|TD|T\*)\b/.test(streamText);
  const lines: string[] = [];
  let cur = "";
  let curY: number | null = null;
  let font = "";

  const flushLine = () => {
    const trimmed = cur.trim();
    if (trimmed) lines.push(trimmed);
    cur = "";
  };
  const appendChunk = (text: string) => {
    if (!text) return;
    if (!hasPositionOps) {
      lines.push(text);
      return;
    }
    if (cur.length > 0 && /[,;:]$/.test(cur) && /^[^\s,;:.)\]]/.test(text)) {
      cur += " ";
    }
    cur += text;
  };

  // 保持 BT、Tf、Tm、Td/TD、T*、Tj/' 与 TJ 的原始顺序，按真实基线合并同行逐词片段（如 Acrobat Capture / 早期扫描 PDF），
  // 同时对不含定位算子的极简 PDF 保持原有逐 Tj 换行行为。
  const tokenRe = /\bBT\b|\/([^\s/]+)\s+[-.\d]+\s+Tf\b|(?:-?\d+(?:\.\d+)?\s+){5}(-?\d+(?:\.\d+)?)\s+Tm\b|-?\d+(?:\.\d+)?\s+(-?\d+(?:\.\d+)?)\s+(?:Td|TD)\b|\bT\*|\(((?:\\.|[^\\()])*)\)\s*(Tj|')|<([\da-fA-F\s]+)>\s*(Tj|')|\[([^\]]*)\]\s*TJ\b/g;
  for (const token of streamText.matchAll(tokenRe)) {
    if (token[0] === "BT") {
      if (hasPositionOps) {
        flushLine();
        curY = null;
      }
      continue;
    }
    if (token[1]) {
      font = token[1];
      continue;
    }
    if (token[2] !== undefined) {
      const nextY = Number(token[2]);
      if (cur.trim() && curY !== null && Math.abs(nextY - curY) > 2.0) {
        flushLine();
      }
      curY = nextY;
      continue;
    }
    if (token[3] !== undefined) {
      const ty = Number(token[3]);
      if (Math.abs(ty) > 0.2) {
        flushLine();
        if (curY !== null) curY += ty;
      }
      continue;
    }
    if (token[0] === "T*") {
      flushLine();
      continue;
    }
    const hex = (s: string) => decode(font, s) ?? decodePdfHexStringRaw(s);
    if (token[4] !== undefined) {
      if (token[5] === "'") flushLine();
      appendChunk(decodePdfLiteralStringRaw(token[4]));
    } else if (token[6] !== undefined) {
      if (token[7] === "'") flushLine();
      appendChunk(hex(token[6]));
    } else if (token[8] !== undefined) {
      let line = "";
      for (const m of token[8].matchAll(/\(((?:\\.|[^\\()])*)\)|<([\da-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g)) {
        if (m[1] !== undefined) line += decodePdfLiteralStringRaw(m[1]);
        else if (m[2]) line += hex(m[2]);
        else if (Number(m[3]) <= -120) line += " ";
      }
      appendChunk(line);
    }
  }
  flushLine();
  return cleanPdfDecodedText(lines.join("\n")).replace(/[ \t]+/g, " ").trim();
}

const BOGUS_PDF_TITLE_RE = /\.(?:eps|ai|png|jpe?g|tiff?|svg|psd|pdf|vsd)$/i;
const TEMPLATE_PDF_TITLE_RE = /^(?:adobe illustrator|insight template|microsoft word|untitled|powerpoint presentation|slide \d+|abstract|introduction|references|bibliography|keywords|index terms|preprint|draft|manuscript|contents|table of contents)\b/i;
const RUNNING_HEADER_LINE_RE = /^(?:arXiv:\s*\d|(?:\d{4}\s+)?(?:international\s+(?:conference|journal|symposium|workshop)|proceedings\s+of|ieee\s+transactions|acm\s+transactions|journal\s+of|vol(?:ume)?\.?\s*\d|no\.?\s*\d|issn\b|isbn\b|doi\s*:|http:\/\/|https:\/\/|page\s*\d+|©|copyright\b)|(?:\d+\.?|[IVX]+\.?)\s+(?:introduction|abstract|background|related work|references)\b)/i;

function isPlausiblePdfTitle(value: string | null): value is string {
  if (!value) return false;
  const trimmed = cleanPdfDecodedText(value).replace(/\s+/g, " ").trim();
  if (trimmed.length < 4) return false;
  if (!/\p{L}/u.test(trimmed)) return false;
  if (/(?:^|[-_.\s])(?:cmyk|tagline|logo|illustration|template|sponsors?|sponsored|banner|artwork)(?:$|[-_.\s])/i.test(trimmed)) return false;
  if (BOGUS_PDF_TITLE_RE.test(trimmed)) return false;
  if (TEMPLATE_PDF_TITLE_RE.test(trimmed)) return false;
  if (RUNNING_HEADER_LINE_RE.test(trimmed)) return false;
  if (trimmed.includes("@") && !/\s/.test(trimmed)) return false;
  return true;
}

function isNoiseFrontPageLine(line: string): boolean {
  const trimmed = line.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length < 3) return true;
  if (!/\p{L}/u.test(trimmed)) return true;
  if (TEMPLATE_PDF_TITLE_RE.test(trimmed)) return true;
  if (RUNNING_HEADER_LINE_RE.test(trimmed)) return true;
  if (/@[a-z0-9.-]+\.[a-z]{2,}/i.test(trimmed)) return true;
  if (/^(?:senior\s+member|member|fellow|student\s+member|ieee|acm)(?:,\s*(?:ieee|acm))?$/i.test(trimmed)) return true;
  if (/^(?:university|department|school|institute|college|laboratory|research)\s+of\b/i.test(trimmed)) return true;
  return false;
}

function authorNames(raw?: string) {
  const line = raw?.replace(/[¹²³⁴⁵⁶⁷⁸⁹\d*†‡]+/gu, "").trim();
  if (!line || isNoiseFrontPageLine(line) || /@|\b(?:University|Institute|Department|School|College|Laboratory|Research|Center|Abstract|Systems?|Introduction)\b/i.test(line)) return [];
  if (/^\p{Lu}[\p{L}'-]+,\s*\p{Lu}[\p{L}.'-]+$/u.test(line)) return [line];
  const names = line.split(/\s*(?:,|;|\band\b|&)\s*/).filter(Boolean);
  return names.length && names.every(n => /^(?:\p{Lu}[\p{L}.'’\-]*\s+){1,4}\p{Lu}[\p{L}.'’\-]+$/u.test(n)) ? names : [];
}

/** 只在标题后、摘要前提取形似人名的行。机构、邮箱、正文和参考文献都不能贡献作者命中。 */
function frontMatter(lines: string[], expected?: string) {
  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    for (let end = i; end < Math.min(i + 3, lines.length); end++) {
      const line = lines[end]!;
      if (isNoiseFrontPageLine(line) || !isPlausiblePdfTitle(line) || line.length > 200) break;
      const title = lines.slice(i, end + 1).join(" ");
      const authors = authorNames(lines[end + 1]);
      const match = !!expected && titlesRoughlyCompatible(expected, title);
      const score = (match ? 100 : 0) + (normalizeTitle(title) === normalizeTitle(expected) ? 30 : 0)
        + (authors.length ? 12 : 0) - i * 2 - (end - i);
      candidates.push({ title, authors, match, score, i });
    }
  }
  return candidates.sort((a,b) => b.score - a.score)[0];
}

function stripReferencesSection(text: string): string {
  const refHeader = /(?:^|\n)\s*(?:(?:\d+(?:\.\d+)?\.?|[IVX]+\.?)\s+)?(?:REFERENCES|References|BIBLIOGRAPHY|Bibliography)\s*(?:\n|$)/;
  const match = refHeader.exec(text);
  if (match && match.index !== undefined) {
    return text.slice(0, match.index);
  }
  return text;
}

function isReferencesOnlyStream(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/\b(?:abstract|introduction)\b/i.test(trimmed.slice(0, 500))) return false;
  const bracketRefs = trimmed.match(/(?:^|\n)\s*\[\d+\]\s+/g);
  return (bracketRefs?.length ?? 0) >= 4;
}

function extractPdfDictField(dictText: string, field: string): string | null {
  const lit = new RegExp(`/${field}\\s*\\(((?:\\\\.|[^\\\\()])*)\\)`).exec(dictText);
  if (lit?.[1]) {
    const val = decodePdfLiteralString(lit[1]).trim();
    if (val) return val;
  }
  const hex = new RegExp(`/${field}\\s*<([0-9a-fA-F\\s]+)>`).exec(dictText);
  if (hex?.[1]) {
    const val = decodePdfHexString(hex[1]).trim();
    if (val) return val;
  }
  return null;
}

function findObjectInObjStm(buffer: Buffer, targetObjNum: number): string | null {
  const streamToken = Buffer.from("stream");
  const endstreamToken = Buffer.from("endstream");
  let cursor = 0;
  let inspected = 0;
  while (cursor < buffer.length && inspected < 40) {
    const startIdx = buffer.indexOf(streamToken, cursor);
    if (startIdx === -1) break;
    let dataStart = startIdx + streamToken.length;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = dataStart;
      continue;
    }
    const endIdx = buffer.indexOf(endstreamToken, dataStart);
    if (endIdx === -1) break;
    const headerContext = buffer.subarray(Math.max(0, startIdx - 320), startIdx).toString("latin1");
    const rawStream = buffer.subarray(dataStart, endIdx);
    cursor = endIdx + endstreamToken.length;

    if (!/\/Type\s*\/ObjStm\b/.test(headerContext)) continue;
    inspected += 1;
    const nMatch = /\/N\s+(\d+)/.exec(headerContext);
    const firstMatch = /\/First\s+(\d+)/.exec(headerContext);
    if (!nMatch || !firstMatch) continue;
    const count = Number(nMatch[1]);
    const firstOffset = Number(firstMatch[1]);
    const decoded = applyStreamFilters(rawStream, headerContext);
    if (!decoded || firstOffset >= decoded.length) continue;

    const headerPart = decoded.subarray(0, firstOffset).toString("latin1").trim();
    const nums = headerPart.split(/\s+/).map(Number);
    for (let i = 0; i < count && i * 2 + 1 < nums.length; i += 1) {
      const objNum = nums[i * 2]!;
      const relOffset = nums[i * 2 + 1]!;
      if (objNum === targetObjNum) {
        const start = firstOffset + relOffset;
        const nextRel = i + 1 < count && (i + 1) * 2 + 1 < nums.length ? nums[(i + 1) * 2 + 1]! : decoded.length - firstOffset;
        const end = Math.min(decoded.length, firstOffset + nextRel);
        return decoded.subarray(start, end).toString("latin1");
      }
    }
  }
  return null;
}

function findPdfInfoDict(buffer: Buffer, latin1: string): string | null {
  let lastInfoRef: { objNum: string; gen: string } | null = null;
  for (const match of latin1.matchAll(/\/Info\s+(\d+)\s+(\d+)\s+R\b/g)) {
    lastInfoRef = { objNum: match[1]!, gen: match[2]! };
  }
  if (!lastInfoRef) return null;
  const objRe = new RegExp(`(?:^|[\\r\\n]|endobj\\s*)${lastInfoRef.objNum}\\s+${lastInfoRef.gen}\\s+obj\\b([\\s\\S]{0,8192}?)endobj`);
  const found = objRe.exec(latin1);
  if (found?.[1]) return found[1];
  return findObjectInObjStm(buffer, Number(lastInfoRef.objNum));
}

function scoreFrontPageLikelihood(text: string): number {
  const head = text.slice(0, 1500);
  let score = 0;
  if (/\b(?:abstract|a\s*b\s*s\s*t\s*r\s*a\s*c\s*t)\b/i.test(head)) score += 6;
  if (/@[a-z0-9.-]+\.[a-z]{2,}/i.test(head)) score += 4;
  if (/\b(?:university|institute|department|school|laboratory)\b/i.test(head)) score += 3;
  if (/\barXiv\s*:\s*\d{4}\.\d{4,5}/i.test(head)) score += 3;
  if (/\b(?:index terms|keywords|ccs concepts)\b/i.test(head)) score += 2;
  if (isReferencesOnlyStream(text)) score -= 10;
  if (/^\s*(?:(?:\d+\.?|[IVX]+\.?)\s+)?references\b/i.test(head)) score -= 8;
  return score;
}

function arxivDoi(doi: string | null) {
  return parseArxivId(doi?.match(/^10\.48550\/arxiv\.(.+)$/i)?.[1]);
}

export function extractPdfTextAndMetadata(buffer: Buffer) {
  const latin1 = buffer.toString("latin1");
  const info = findPdfInfoDict(buffer, latin1) ?? /\/Info\s*(<<[\s\S]*?>>)/.exec(latin1)?.[1] ?? "";
  const fonts = fontDecoder(latin1, applyStreamFilters);
  const evidence: VerifyPdfEvidence[] = [];
  const metaDois = new Set<string>();
  const stampArxivIds: Array<{ normalized: string; base: string; page: number; snippet: string }> = [];
  function addArxiv(id: unknown, source: string, page = 0) {
    const parsed = parseArxivId(id);
    if (!parsed) return;
    stampArxivIds.push({ ...parsed, page, snippet: parsed.normalized });
    evidence.push({ page, field: "arxivId", snippet: parsed.normalized, source, strength: "strong" });
  }
  function addDoi(text: string | null, source: string) {
    const doi = normalizeDoi(text);
    if (!doi) return;
    metaDois.add(doi);
    evidence.push({ page: 0, field: "doi", snippet: doi, source, strength: "strong" });
    addArxiv(arxivDoi(doi)?.normalized, source + ":arxiv-doi");
  }
  for (const field of ["doi", "DOI", "Doi"]) addDoi(extractPdfDictField(info, field), "info");
  // IEEE Xplore 等出版商常把官方 DOI 放在 /Info /Subject（如 "Venue;2005;1; ;10.1109/INFCOM.2005.1497898"）
  const infoSubject = extractPdfDictField(info, "Subject");
  if (infoSubject) {
    const subjectDois = [...new Set(
      [...infoSubject.matchAll(/\b(10\.\d{4,9}\/[^\s;"'<>()[\]]+)/gi)]
        .map(m => normalizeDoi(m[1]))
        .filter((d): d is string => !!d),
    )];
    if (subjectDois.length === 1) {
      addDoi(subjectDois[0]!, "info:subject");
    }
  }
  for (const field of ["arXivID", "arxiv_id", "arXivId"]) addArxiv(extractPdfDictField(info, field), "info");
  const title = extractPdfDictField(info, "Title");
  const infoTitle = isPlausiblePdfTitle(title) ? title : null;
  const infoAuthor = extractPdfDictField(info, "Author");
  if (infoTitle) evidence.push({ page: 0, field: "title", snippet: infoTitle, source: "info", strength: "weak" });
  if (infoAuthor) evidence.push({ page: 0, field: "firstAuthor", snippet: infoAuthor, source: "info", strength: "weak" });
  function xmp(xml: string) {
    for (const block of xml.matchAll(/<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/gi)) {
      for (const m of block[1]!.matchAll(/<rdf:li\b[^>]*>([^<]+)<\/rdf:li>/gi))
        evidence.push({ page: 0, field: "firstAuthor", snippet: m[1]!.trim(), source: "xmp", strength: "weak" });
    }
    for (const m of xml.matchAll(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/gi)) {
      const snippet = m[1]!.replace(/<[^>]+>/g, "").trim();
      if (isPlausiblePdfTitle(snippet)) evidence.push({ page: 0, field: "title", snippet, source: "xmp", strength: "weak" });
    }
    for (const m of xml.matchAll(/<(?:prism:doi|pdfx:doi|dc:identifier)\b[^>]*>([^<]+)<\/|(?:prism:doi|pdfx:doi)=["']([^"']+)/gi))
      addDoi(m[1] ?? m[2]!, "xmp");
  }
  xmp(buffer.toString("utf8"));
  const xmpDoi = [...metaDois][0] ?? null;

  // Scan stream ... endstream blocks across the entire PDF, skipping binary image/font/xref/objstm streams
  const extractedStreams: Array<{ objNum: number | null; text: string; isArxivStamp: boolean }> = [];
  const streamToken = Buffer.from("stream");
  const endstreamToken = Buffer.from("endstream");
  let cursor = 0;
  let totalExtractedChars = 0;
  const MAX_TEXT_CHUNKS = 300;
  const MAX_EXTRACTED_CHARS = 400_000;

  while (cursor < buffer.length && extractedStreams.length < MAX_TEXT_CHUNKS && totalExtractedChars < MAX_EXTRACTED_CHARS) {
    const startIdx = buffer.indexOf(streamToken, cursor);
    if (startIdx === -1) break;
    let dataStart = startIdx + streamToken.length;
    if (buffer[dataStart] === 0x0d && buffer[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buffer[dataStart] === 0x0a || buffer[dataStart] === 0x0d) dataStart += 1;
    else {
      cursor = dataStart;
      continue;
    }
    const endIdx = buffer.indexOf(endstreamToken, dataStart);
    if (endIdx === -1) break;
    const headerContext = latin1.slice(Math.max(0, startIdx - 8192, latin1.lastIndexOf("endobj", startIdx) + 6), startIdx);
    const rawStream = buffer.subarray(dataStart, endIdx);
    cursor = endIdx + endstreamToken.length;

    if (
      /\/Subtype\s*\/(?:Image|Type1C|CIDFontType0C|OpenType)\b/.test(headerContext)
      || /\/Type\s*\/(?:XRef|ObjStm)\b/.test(headerContext)
      || /\/Length1\b/.test(headerContext)
    ) {
      continue;
    }

    const decodedBytes = applyStreamFilters(rawStream, headerContext);
    if (!decodedBytes) continue;

    const rawDecodedLatin1 = decodedBytes.toString("latin1");
    if (/\/Type\s*\/Metadata\b/.test(headerContext)) {
      if (/\/Filter/.test(headerContext)) xmp(decodedBytes.toString("utf8"));
      continue;
    }
    const obj = /(\d+)\s+\d+\s+obj\b/.exec(headerContext);
    const objNum = obj ? Number(obj[1]) : null;
    const contentText = extractTextFromPdfContentStream(rawDecodedLatin1, fonts.forStream(objNum, headerContext));
    if (contentText.length > 0) {
      const isArxivStamp = /\/arXivStAmP\b/i.test(headerContext + "\n" + rawDecodedLatin1)
        || /\/ArXivWatermark\b(?!\s+\d+\s+\d+\s+R)/i.test(headerContext)
        || fonts.watermarks.has(objNum ?? -1)
        || /^\s*arXiv\s*:\s*(?:\d{4}\.\d{4,5}(?:v\d+)?|[a-z][a-z0-9.-]*\/\d{7}(?:v\d+)?)\s*\[[a-z.-]+\]/im.test(contentText);
      extractedStreams.push({ objNum, text: contentText, isArxivStamp });
      totalExtractedChars += contentText.length;
    }
  }

  // 尽量将真正的第 1 页内容流排到 pages[0]，避免线性化/重排 PDF 把第 12 页当成首页
  const firstPageObjs = new Set([...fonts.pages].filter(([,page]) => page === 1).map(([id]) => id));
  let orderedStreams = extractedStreams;
  if (firstPageObjs.size > 0) {
    const front = extractedStreams.filter(s => s.objNum !== null && firstPageObjs.has(s.objNum));
    const rest = extractedStreams.filter(s => s.objNum === null || !firstPageObjs.has(s.objNum));
    if (front.length > 0) {
      orderedStreams = [...front, ...rest];
    }
  } else if (extractedStreams.length > 1) {
    let bestIdx = 0;
    let bestScore = scoreFrontPageLikelihood(extractedStreams[0]!.text);
    for (let i = 1; i < extractedStreams.length; i += 1) {
      const score = scoreFrontPageLikelihood(extractedStreams[i]!.text);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx > 0 && bestScore >= 4) {
      orderedStreams = [
        extractedStreams[bestIdx]!,
        ...extractedStreams.slice(0, bestIdx),
        ...extractedStreams.slice(bestIdx + 1),
      ];
    }
  }

  // 首页有多个内容流时按 Contents 顺序合并。独立水印不占用题名和作者所在的首页。
  const first = [...firstPageObjs].map(n => orderedStreams.find(s => s.objNum === n)?.text ?? "").join("\n").trim();
  const pages = orderedStreams.map((stream, idx) => {
    const page = fonts.pages.get(stream.objNum ?? -1) ?? (fonts.pages.size ? 0 : idx + 1);
    if (stream.isArxivStamp) {
      // 仅升格水印本身，同一流中正文或参考文献提到的其他编号仍为弱信号。
      const stamp = stream.text.match(/^\s*arxiv\s*:\s*[\w./-]+\s*\[[a-z.-]+\]/im)?.[0]
        ?? stream.text.replace(/\s+/g, "");
      const id = /arxiv[:.]?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z][a-z0-9.-]*\/\d{7}(?:v\d+)?)/i.exec(stamp.replace(/\s+/g, ""));
      if (id) addArxiv(id[1], "arxiv-stamp", page);
    }
    for (const m of stream.text.matchAll(/\b(arxiv\s*:\s*[\w./-]+|10\.\d{4,9}\/[^\s"'<>()[\]]+)/gi)) {
      if (evidence.length > 200) break;
      const doi = normalizeDoi(m[1]);
      evidence.push({ page, field: doi ? "doi" : "arxivId", snippet: m[1]!, source: "body", strength: "weak" });
    }
    return stream.text;
  });

  const front = fonts.pages.size ? first : orderedStreams.find(s => !s.isArxivStamp)?.text || pages[0] || "";
  const headerDoi = /^(?:doi:\s*|https?:\/\/doi\.org\/)?(10\.48550\/arxiv\.[\w./-]+)\s*$/im.exec(
    stripReferencesSection(front).split(/\n(?:abstract|introduction)\b/i)[0]!.split("\n").slice(0, 8).join("\n"));
  if (headerDoi) addArxiv(arxivDoi(normalizeDoi(headerDoi[1]))?.normalized, "front:arxiv-doi", 1);
  return { infoTitle, infoAuthor, xmpDoi, metaDois: [...metaDois], pages, stampArxivIds, evidence, front };
}

export interface VerifyPdfCommand {
  pdfPath: string;
  expect: {
    doi?: string;
    arxivId?: string;
    title?: string;
    firstAuthor?: string;
  };
}

export async function verifyPdfIdentity(command: VerifyPdfCommand): Promise<VerifyPdfResult> {
  const resolved = path.resolve(command.pdfPath);
  let buffer: Buffer;
  try {
    buffer = await fs.readFile(resolved);
  } catch (error) {
    return {
      outcome: "unconfirmed",
      statusDetail: "invalid_pdf",
      ocrRequired: false,
      pdfPath: resolved,
      pdfVerificationStatus: "invalid_pdf",
      found: { title: null, authors: [], doi: null, arxivId: null },
      matchedFields: [],
      mismatchedFields: [],
      missingInPdfFields: [],
      evidence: [],
      note: `Could not read PDF file: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (!validatePdfBytes(buffer)) {
    return {
      outcome: "unconfirmed",
      statusDetail: "invalid_pdf",
      ocrRequired: false,
      pdfPath: resolved,
      pdfVerificationStatus: "invalid_pdf",
      found: { title: null, authors: [], doi: null, arxivId: null },
      matchedFields: [],
      mismatchedFields: [],
      missingInPdfFields: [],
      evidence: [],
      note: "File failed %PDF- / %%EOF header-footer integrity validation.",
    };
  }

  const extracted = extractPdfTextAndMetadata(buffer);
  const { expect } = command;
  const { evidence, metaDois, stampArxivIds } = extracted;
  const lines = stripReferencesSection(extracted.front).split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .slice(0, 30);
  const end = lines.findIndex(l => /^(?:abstract|introduction|index terms|keywords)\b/i.test(l));
  const front = frontMatter(end < 0 ? lines : lines.slice(0, end), expect.title);
  // 首页有作者块时优先使用连贯的标题；否则按与期望的相似度择优展示元数据。
  const titles = evidence.filter(e => e.field === "title").map(e => ({
    title: e.snippet, score: expect.title && titlesRoughlyCompatible(expect.title, e.snippet) ? 2 : 0,
  }));
  if (front) titles.push({ title: front.title, score: front.authors.length || front.match ? 3 : 1 });
  const title = titles.sort((a,b) => b.score - a.score)[0]?.title ?? null;
  const authors = front?.authors ?? [];
  // 元数据只能补充展示，且须有可信题名配对；相同姓氏出现在这里不能通过核验。
  const metaAuthors = evidence.filter(e => e.field === "firstAuthor" && e.strength === "weak" &&
    evidence.some(t => t.source === e.source && t.field === "title" && t.snippet === title))
    .flatMap(e => authorNames(e.snippet));
  if (front) evidence.push({ page: 1, field: "title", snippet: front.title, source: "front", strength: "medium" });
  if (authors[0]) evidence.push({ page: 1, field: "firstAuthor", snippet: authors[0], source: "author-block", strength: "medium" });

  const matchedFields: string[] = [], mismatchedFields: string[] = [], missingInPdfFields: string[] = [];
  const compare = (key: string, found: boolean, match: boolean) =>
    (!found ? missingInPdfFields : match ? matchedFields : mismatchedFields).push(key);
  const doi = normalizeDoi(expect.doi);
  const arxiv = parseArxivId(expect.arxivId) ?? arxivDoi(doi);
  if (doi) compare("doi", !!metaDois.length, metaDois.every(d => d === doi));
  if (arxiv) compare("arxivId", !!stampArxivIds.length,
    stampArxivIds.every(a => a.base === arxiv.base && (!arxiv.version || !parseArxivId(a.normalized)?.version || a.normalized === arxiv.normalized)));
  if (expect.title) compare("title", !!front, !!front?.match);
  if (expect.firstAuthor) compare("firstAuthor", !!authors.length, authorMatches(authors[0] ?? "", expect.firstAuthor));

  // 强标识之间不投票。即便其中一个命中，另一个明确冲突仍须拒绝。
  const hardConflict = mismatchedFields.some(k => k === "doi" || k === "arxivId") ||
    (front && front.i < 5 && front.title.length >= 12 && mismatchedFields.includes("title") && mismatchedFields.includes("firstAuthor"));
  const strong = matchedFields.includes("doi") || matchedFields.includes("arxivId");
  const pair = matchedFields.includes("title") && matchedFields.includes("firstAuthor");
  const outcome = hardConflict ? "contradicted" : strong || pair ? "verified" : "unconfirmed";
  const ocrRequired = !extracted.pages.length && !evidence.length;
  const statusDetail: VerifyPdfStatusDetail = outcome === "verified"
    ? matchedFields.includes("doi") ? "verified_by_doi" : strong ? "verified_by_arxiv_id" : "verified_by_title_and_author"
    : ocrRequired ? "ocr_required" : outcome;
  return {
    outcome, statusDetail, ocrRequired, pdfPath: resolved, pdfVerificationStatus: "valid_pdf",
    found: { title, authors: authors.length ? authors : metaAuthors, doi: metaDois[0] ?? null, arxivId: stampArxivIds[0]?.normalized ?? null },
    evidence, matchedFields, mismatchedFields, missingInPdfFields,
    note: outcome === "verified" ? "身份已核验 " + matchedFields.join(", ")
      : hardConflict ? "身份冲突 " + mismatchedFields.join(", ")
      : "身份依据不足，请人工核对标识、首页题名和首作者。" + (ocrRequired ? " 需要 OCR。" : ""),
  };
}

/** 所有自动发布和手动绑定共用此决策。未知状态与无效文件一律拒绝。 */
export function decidePublication(check?: Pick<VerifyPdfResult, "outcome" | "pdfVerificationStatus">) {
  if (!check || check.pdfVerificationStatus !== "valid_pdf") return "discard";
  return check.outcome === "verified" ? "publish" : check.outcome === "unconfirmed" ? "review" : "discard";
}
