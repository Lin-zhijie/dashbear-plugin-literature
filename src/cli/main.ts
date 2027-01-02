#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { assignedRoot, bindArguments, bindPayload, direct, expert, sessionReceipt } from "./expert.js";
import { cliPrefix } from "./prefix.js";
import { diagnoseCli } from "./doctor.js";
import { randomUUID } from "node:crypto";
import { deriveGap } from "../domain/literature-gap.js";
import { attention, materialIssues, triageValues } from "../core/attention.js";
import { quote, readingNext, sourceNext } from "../application/next.js";
import { z } from "zod";
import { literatureOperations } from "../mcp/literature-tools.js";
import { LiteratureService } from "../application/literature-service.js";
import { defaultLiteratureConfigPath } from "../standalone/config.js";
import { LITERATURE_MANIFEST } from "../manifest.js";
import { guideForCli } from "../application/surface.js";
import {
  catalog,
  attach,
  annotate,
  locate,
  triage,
  mutateGroup,
  prepareReading,
  recordAt,
  selectGroups,
  syncSnapshot,
} from "../library/catalog.js";
import { ingest, options } from "../library/ingest.js";
import { downloadProgress, isPendingDownload } from "../library/downloads.js";
import { groupEdit, suggest } from "../library/groups.js";
import {
  itemSchema,
  itemsOf,
  normalizeItem,
  resolveReference,
  sources,
  type Source,
} from "../library/import.js";
import { locked, readOptional } from "../library/storage.js";
import { normalizeDoi } from "../domain/literature.js";

import {
  triageContract,
  triageFile,
  catalogFor,
  helpFor,
  commandName,
  allowed,
  operation,
  parseArgs,
  checkGuidance,
} from "./catalog.js";
const argv = process.argv.slice(2),
  words: string[] = [];
const flags: Record<string, string | number | boolean | string[]> =
  Object.create(null);
const str = (name: string) =>
  typeof flags[name] === "string" ? (flags[name] as string) : undefined;
const many = (name: string) => {
  const v = flags[name];
  return Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
};
const config = () => defaultLiteratureConfigPath();
const traceId = randomUUID();
async function read(file: string) {
  const text =
    file === "-"
      ? await new Promise<string>((resolve, reject) => {
          let s = "";
          process.stdin
            .setEncoding("utf8")
            .on("data", (v) => (s += v))
            .on("end", () => resolve(s))
            .on("error", reject);
        })
      : await fs.readFile(file, "utf8");
  const data: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (expert) await bindPayload(data);
  return data;
}
async function workspace() {
  if (flags.root && flags.library)
    throw new Error("--root 和 --library 不能同时使用");
  if (expert) return assignedRoot();
  if (str("library")) {
    const dir = path.resolve(str("library")!);
    if (path.basename(dir) !== "literature")
      throw new Error("--library 应指向 literature 目录");
    return path.dirname(dir);
  }
  const selected =
    str("root") ??
    JSON.parse((await readOptional(config())) ?? "{}").activeWorkspace;
  if (!selected) throw new Error("请选择 --root 工作目录或 --library 文献库");
  const dir = path.resolve(selected);
  if (path.basename(dir).toLowerCase() === "literature")
    throw new Error(
      "请用 --library 指向库本身，以免创建重复的 literature 目录",
    );
  return dir;
}
async function logEvent(event: Record<string, unknown>) {
  const logs = path.join(path.dirname(config()), "logs");
  await fs.mkdir(logs, { recursive: true });
  await fs.appendFile(
    path.join(logs, "cli.ndjson"),
    JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n",
  );
}
const service = new LiteratureService({
  mode: "standalone",
  expert,
  downloadRuntime: {
    get profileRoot() { return path.join(path.dirname(config()), "browser-profile"); },
  },
});
const commands = literatureOperations({
  service,
  caller: { id: "local-cli", kind: "local", allowedRoots: [] },
  mode: "standalone",
  traceSink: {
    write: (e) =>
      expert ? Promise.resolve() : logEvent({
        traceId: e.traceId,
        tool: e.tool,
        ok: e.ok,
        durationMs: e.durationMs,
      }),
  },
});
const catalogData = catalogFor(commands, expert, direct);
const help = helpFor(catalogData, []);
function requireValue(s: string | undefined, what: string) {
  if (!s) throw new Error("缺少 " + what);
  return s;
}
async function main(): Promise<Record<string, unknown>> {
  const [cmd, sub, id, name] = words;
  if (flags.version) return { version: LITERATURE_MANIFEST.version };
  if (flags.help || !cmd)
    return {
      help: helpFor(catalogData, words),
      ...(flags.json ? { catalog: catalogData } : {}),
    };
  const supported = allowed(commandName(words));
  const unknown = Object.keys(flags).find((k) => !supported.includes(k));
  if (unknown) throw new Error("此操作不支持 --" + unknown);
  if (expert && cmd === "library" && sub === "locate")
    throw Error("请使用 library attach 绑定已分配的正文副本");
  if (expert && cmd === "doctor") throw Error("会话中请使用 guide bootstrap 核对方法");
  if (cmd === "doctor") {
    const snapshot = await service.guidanceSnapshot();
    const docs = snapshot.entries.filter(e => e.status === "active").map(e => e.content);
    // SEA 自带构建时文档。若二进制随插件分发，再检查同一插件目录中更新过的引导。
    const dir = path.resolve(path.dirname(process.execPath), "../../guidance");
    if (path.basename(process.execPath).startsWith("dashbear-literature") &&
        path.basename(path.dirname(process.execPath)) === "cli" &&
        path.basename(path.resolve(process.execPath, "../..")) === "dist") {
      const files = await fs.readdir(dir).catch(e => {
        if (e.code === "ENOENT") return [];
        throw e;
      });
      for (const file of files.filter(f => f.endsWith(".md")))
        docs.push(await fs.readFile(path.join(dir, file), "utf8"));
    }
    const guidance = checkGuidance(catalogData, [snapshot.philosophy, ...docs]);
    return {
      ok: !guidance.missing.length,
      comparison: await diagnoseCli(catalogData.commands, LITERATURE_MANIFEST.version),
      guidance,
      version: LITERATURE_MANIFEST.version,
      mode: "cli",
      node: process.version,
      commands: catalogData.commands.map((c) => c.command),
      root: await workspace().catch(() => null),
      bootstrap: !!snapshot.entries.length,
    };
  }
  if (cmd === "schema") {
    if ((sub === "library" && id === "triage" && words.length === 3) ||
        (sub === "library triage" && words.length === 2)) return { ...triageContract(expert && !direct) };
    if (expert && sub === "corpus") {
      return { command: catalogData.commands.find(c => c.command === "corpus") };
    }
    const c = commands.get(operation(sub ?? ""));
    if (c)
      return {
        input: z.toJSONSchema(c.schema, { io: "input" }),
        output: z.toJSONSchema(c.output),
      };
    if (sub === "group")
      return { input: z.toJSONSchema(groupEdit, { io: "input" }) };
    if (sub === "import" || sub === "add")
      return { input: z.toJSONSchema(expert
        ? options.extend({ mode: z.literal("copy").default("copy") })
        : options, { io: "input" }) };
    throw new Error(help);
  }
  if (
    words.length >
    (cmd === "group" && sub === "rename"
      ? 4
      : ["group", "library", "guide"].includes(cmd)
        ? 3
        : ["schema", "audit"].includes(cmd)
          ? 2
          : 1)
  )
    throw new Error(help);
  if (
    (cmd === "group" &&
      words.length >
        (sub === "rename" ? 4 : ["suggest", "list"].includes(sub!) ? 2 : 3)) ||
    (cmd === "library" &&
      words.length > (["show", "locate", "prepare", "triage", "attach", "annotate"].includes(sub!) ? 3 : 2))
  )
    throw new Error(help);
  if (
    (cmd === "group" && sub === "create" && !id) ||
    (cmd === "group" && sub === "rename" && !name)
  )
    throw new Error("缺少分组名称");
  if (flags.from && flags.input) throw new Error("请选择一个输入");
  if (
    (flags.rule && (flags.auto || flags.alias)) ||
    (flags.auto && flags.noAuto)
  )
    throw new Error("请分别配置普通组和智能组规则");
  if (flags.match && !["any", "all"].includes(String(flags.match)))
    throw new Error("请用 --match any 或 all");
  const input = str("input") ? await read(str("input")!) : undefined;
  const data = Object.fromEntries(
    Object.entries(flags).filter(
      ([k]) =>
        ![
          "input",
          "out",
          "root",
          "library",
          "json",
          "group",
          "folder",
          "dryRun",
          "metadataOnly",
          "from",
          "alias",
          "hash",
          "match",
          "noChildren",
        ].includes(k) &&
        (k !== "key" || cmd === "citations"),
    ),
  );
  if (
    cmd === "group" ||
    cmd === "library" ||
    cmd === "add" ||
    cmd === "import"
  ) {
    const root = await workspace(),
      groups = many("group");
    const runtime = {
      profileRoot: path.join(path.dirname(config()), "browser-profile"),
    };
    if (cmd === "add" || cmd === "import") {
      const payload: Source[] = str("from")
        ? await sources(root, str("from")!)
        : itemsOf(input ?? data).map((data) => ({ data }));
      const metadata = Object.fromEntries(
        Object.entries(data).filter(([k]) =>
          Object.hasOwn(itemSchema.shape, k),
        ),
      );
      if ((str("from") || str("input")) && Object.keys(metadata).length) {
        if (payload.length !== 1) throw new Error("批量输入请逐篇提供元数据");
        const row = payload[0]!;
        row.data = { ...(row.data as object), ...metadata };
      }
      return ingest(
        root,
        payload,
        { ...flags, ...(expert && { mode: "copy" }), online: cmd === "add", groups },
        runtime,
      );
    }
    if (cmd === "group" && sub !== "list" && sub !== "suggest") {
      const rules = async (f: string) => {
        const r = await read(f);
        return z
          .array(z.unknown())
          .min(1)
          .parse(Array.isArray(r) ? r : (r as { all?: unknown })?.all);
      };
      const fileKeys = sub === "add" && str("from")
        ? z.array(z.string().min(1)).min(1).parse(await read(str("from")!)) : [];
      return mutateGroup(root, {
        action: sub,
        id,
        name: sub === "create" ? id : name,
        parent: str("parent"),
        keys: [...many("key"), ...fileKeys],
        ungrouped: flags.ungrouped,
        query: str("query"),
        round: flags.round,
        aliases: flags.alias,
        all: str("rule") ? await rules(str("rule")!) : undefined,
        auto: flags.noAuto
          ? null
          : str("auto")
            ? await rules(str("auto")!)
            : undefined,
      });
    }
    if (sub === "sync")
      return locked(root, async () => ({
        saved: true,
        entries: (await syncSnapshot(root)).entries,
      }));
    if (sub === "triage") {
      const keys = [...(id ? [id] : []), ...many("key")];
      const file = str("from");
      if (file && keys.length) throw new Error("--from 与直接指定 key 不能混用");
      // 文件可按篇决定深度，也可只列 key 共用命令行决定。
      if (!file && !keys.length) throw new Error("请给出论文目录键 KEY、--key 或 --from 非空 JSON 数组");
      const rows = file ? triageFile.parse(await read(file)) : keys;
      if (!flags.depth && rows.some(row => typeof row === "string" || !row.depth))
        throw new Error("每篇论文都需要 depth，请提供 --depth core、skim 或 excluded");
      const defaults = { depth: str("depth"), note: str("note"), run: str("run") };
      return triage(root, rows.map(row => ({
        ...defaults, ...(typeof row === "string" ? { key: row } : row),
      })));
    }
    if (sub === "prepare")
      return prepareReading(root, requireValue(id ?? many("key")[0], "key"));
    if (sub === "attach" || sub === "locate" || sub === "annotate") {
      const keys = [...(id ? [id] : []), ...many("key")];
      if (keys.length !== 1) throw new Error("请指定一个论文 key");
      const key = keys[0]!;
      if (sub === "annotate") return annotate(root, key, {
        ...(flags.summary && { summary: str("summary") }),
        ...(flags.category && { category: str("category") }),
        ...(flags.keywords && { keywords: many("keywords").flatMap(v => v.split(/[,，]/)) }),
      });
      return (sub === "attach" ? attach : locate)(root, key, requireValue(str("from"), "--from"));
    }
    const scan = await catalog(root, !flags.noChildren, !!flags.hash);
    if (cmd === "group") {
      if (sub === "suggest")
        return suggest(
          scan.collections,
          input
            ? itemsOf(input).map((v) => {
                const m = normalizeItem(v);
                return {
                  title: m.title,
                  summary: m.summary ?? null,
                  keywords: m.keywords ?? [],
                };
              })
            : scan.entries.map((p) => ({
                title: p.name,
                keywords: p.keyInfo.keywords,
                summary: p.summary,
              })),
        );
      return {
        groups: scan.collections.map(({ keys, ...g }) => ({
          ...g,
          count: keys.length,
        })),
        ungrouped: scan.ungrouped.length,
        ...(scan.ungrouped.length ? { next: `有 ${scan.ungrouped.length} 篇未归组，请用 ${cliPrefix} group add 组名 --ungrouped --root W 归位。` } : {}),
        warnings: scan.warnings,
      };
    }
    if (sub === "show") {
      const paper = scan.entries.find((e) => e.key === (id ?? many("key")[0]));
      if (!paper) throw new Error("未找到论文");
      const { record } = paper.looseFile
        ? { record: null }
        : await recordAt(root, paper);
      const existsAt = async (rel: string, kind: "file" | "dir") => {
        try {
          const stat = await fs.lstat(path.join(root, rel));
          if (stat.isSymbolicLink()) return false;
          return kind === "file" ? stat.isFile() : stat.isDirectory();
        } catch {
          return false;
        }
      };
      const workspaceDir = paper.looseFile ? null : paper.directory;
      const readmePath = workspaceDir ? `${workspaceDir}/README.md` : null;
      const readmeExists = readmePath ? await existsAt(readmePath, "file") : false;
      const extractsExists = workspaceDir ? await existsAt(`${workspaceDir}/extracts`, "dir") : false;
      const evidenceExists = workspaceDir ? await existsAt(`${workspaceDir}/evidence`, "dir") : false;
      return {
        paper,
        record,
        workspaceDir,
        readmePath,
        readmeExists,
        extractsExists,
        evidenceExists,
        ...(paper.reference
          ? {
              source: await resolveReference(record?.material).catch(
                () => null,
              ),
            }
          : {}),
      };
    }
    if (sub === "check") {
      const problems = new Map<string, string[]>();
      for (const { key, kind } of scan.issues) {
        const list = problems.get(key) ?? [];
        list.push(kind);
        problems.set(key, list);
      }
      return {
        ...readingNext(scan.entries, root),
        counts: scan.counts,
        issues: scan.issues,
        warnings: scan.warnings,
        entries: scan.entries.map(e => {
          const issues = new Set([...materialIssues(e), ...(problems.get(e.key) ?? [])]);
          const hashMatches = flags.hash && e.materialHash && e.files.pdf
            ? e.materialHash === e.facts.sha256 : undefined;
          if (hashMatches === false) issues.add("hash_mismatch");
          return {
            key: e.key, title: e.name, url: e.keyInfo.url, doi: e.keyInfo.doi,
            materialState: e.materialState, gap: e.gap, attention: attention(e),
            ...(e.materialState === "brokenReference"
              ? {
                  nextAction: expert
                    ? "原件缺失或摘要变化，请用 library attach 核验合法取得的正文。"
                    : "原件已移动或摘要变化，用 library locate 按摘要重连。",
                }
              : {}),
            issues: [...issues], sha256: e.facts.sha256, hashMatches,
            ...(e.reference ? { referenceAvailable: e.materialState !== "brokenReference" } : {}),
          };
        }),
      };
    }
    if (sub !== "list" && sub !== "find") throw new Error(help);
    const triageFilter = z.enum(triageValues).optional().parse(flags.triage);
    const scope = selectGroups(scan, groups, flags.match === "all").filter(
      (p) =>
        (!flags.doi ||
          (!!normalizeDoi(flags.doi) &&
            normalizeDoi(p.keyInfo.doi) === normalizeDoi(flags.doi))) &&
        (!flags.round || p.provenance.surveyRound === flags.round) &&
        (!flags.query ||
          JSON.stringify(p, (key, value) => key === "attention" ? undefined : value)
            .toLowerCase()
            .includes(String(flags.query).toLowerCase())),
    );
    const hits = scope.filter(p => {
      const a = attention(p);
      return (!triageFilter || a.triage === triageFilter) &&
        (!flags.corePending || a.corePending) &&
        (!flags.qaPending || a.qaPending) &&
        (!flags.locatorMissing || a.locatorMissing) &&
        (!flags.pendingDownloads || a.downloadGap);
    });
    const offset = Number(flags.offset ?? 0),
      limit = Number(flags.limit ?? (flags.out && flags.pendingDownloads ? hits.length : 20));
    return {
      root,
      total: hits.length,
      ...readingNext(hits, root, [
        ...groups.map(group => "--group " + quote(group)),
        ...(triageFilter ? ["--triage " + triageFilter] : []),
        ...(flags.corePending ? ["--core-pending"] : []),
        ...(flags.qaPending ? ["--qa-pending"] : []),
        ...(flags.locatorMissing ? ["--locator-missing"] : []),
        ...(flags.pendingDownloads ? ["--pending-downloads"] : []),
        ...(flags.noChildren ? ["--no-children"] : []),
        ...(flags.match === "all" ? ["--match all"] : []),
        ...(flags.round ? ["--round " + flags.round] : []),
        ...(str("doi") ? ["--doi " + quote(str("doi")!)] : []),
        ...(str("query") ? ["--query " + quote(str("query")!)] : []),
      ]),
      downloadProgress: downloadProgress(scope),
      offset,
      limit,
      nextOffset:
        limit > 0 && offset + limit < hits.length ? offset + limit : null,
      issues: scan.issues,
      warnings: scan.warnings,
      entries: hits.slice(offset, offset + limit).map((p) => ({
        key: p.key,
        title: p.name,
        directory: p.directory,
        ...(p.looseFile ? { looseFile: p.looseFile } : {}),
        ...(p.files.pdf
          ? {
              pdfPath:
                p.directory + "/" + (p.looseFile ?? p.pdfFile ?? "paper.pdf"),
            }
          : {}),
        groups: p.groupNames,
        files: p.files,
        reading: p.reading,
        attention: attention(p),
        materialState: p.materialState,
        gap: p.gap,
        reference: p.reference,
        identity: p.facts.identityStatus,
        pendingDownload: isPendingDownload(p),
        ...(flags.pendingDownloads
          ? {
              targetPath: p.directory + "/paper.pdf",
              nextAction: p.gap?.nextAction ?? "用 add 补下正文，或用 library attach 绑定已合法取得的 PDF。",
              surveyRound: p.provenance.surveyRound,
              doi: p.keyInfo.doi,
              arxivId: p.keyInfo.arxivId,
              pmid: p.keyInfo.pmid,
              url: p.keyInfo.url,
              downloadStatus: p.facts.downloadStatus,
              checkedAt: p.facts.checkedAt,
              reviewCandidate: p.facts.reviewCandidate,
            }
          : {}),
      })),
    };
  }

  const fn = commands.get(operation(cmd));
  if (!fn) throw new Error(help);
  const args: Record<string, unknown> = Object.create(null);
  if (Array.isArray(input))
    args[
      cmd === "normalize" ? "items" : cmd === "citations" ? "seeds" : "records"
    ] = input;
  else if (input) Object.assign(args, input);
  if (
    cmd === "normalize" &&
    Array.isArray(args.records) &&
    args.sourceOutcome
  ) {
    const source = (args.sourceOutcome as { source: string }).source;
    args.items = args.records.map((record) => ({ source, record }));
  }
  if ((cmd === "audit" || cmd === "export") && args.records) {
    for (const k of ["traceId", "ok", "warnings", "next", "summary", "issues"])
      delete args[k];
  }
  if (cmd === "guide" && (!input || sub)) {
    if (sub === "entry") args.entryId = requireValue(id, "entryId");
    else args.category = sub ?? "bootstrap";
  }
  if (cmd === "corpus") {
    if (
      flags.root ||
      flags.library ||
      (!args.workspaceRoot && !flags.workspaceRoot)
    )
      args.workspaceRoot = await workspace();
    if (flags.group) args.group = many("group")[0];
  }
  if (cmd === "audit" && sub) args.operation = sub;
  for (const [k, v] of Object.entries(data)) {
    if (k === "key" && cmd === "citations") {
      args.key = many("key")[0];
      continue;
    }
    const field = k === "output" ? "outputPath" : k === "file" ? "pdfPath" : k;
    if (field in args && args[field] !== v)
      throw new Error("参数冲突 " + field);
    args[field] = k === "expect" ? await read(String(v)) : v;
  }
  const result = await fn.execute(args);
  if (cmd === "guide" || cmd === "get_guidance") return guideForCli(result);
  if (cmd === "download") {
    const m = result.manifest as import("../domain/literature.js").DownloadManifest;
    result.ok =
      m.downloadStatus === "downloaded";
    const gap = deriveGap(m);
    result.gap = gap;
    result.next = gap?.nextAction ?? (
      m.paperIdentityStatus === "verified"
        ? "已核验。长期保留请使用 import --mode copy"
        : "请用 verify --file … --expect … 核验正文身份");
  }
  if (cmd === "verify") result.ok = result.outcome === "verified";
  if (cmd === "search") {
    const source = result.sourceOutcome as { outcome: string };
    result.ok = ["succeeded", "empty"].includes(source.outcome);
    Object.assign(result, sourceNext([source]), { gap: deriveGap(source) });
  }
  if (cmd === "export") result.ok = result.inputCount === result.outputCount;
  if (cmd === "resolve")
    result.ok = ["resolved", "probable"].includes(String(result.outcome));
  if (cmd === "citations") {
    const seeds = result.seedResults as {
      sourceOutcomes: { outcome: string }[];
    }[];
    const outcomes = seeds.flatMap(s => s.sourceOutcomes);
    for (const outcome of outcomes) Object.assign(outcome, { gap: deriveGap(outcome) });
    Object.assign(result, sourceNext(outcomes));
    result.ok =
      seeds.length > 0 &&
      seeds.every((s) =>
        s.sourceOutcomes.some((o) =>
          ["succeeded", "empty"].includes(o.outcome),
        ),
      );
  }
  if (cmd === "audit" && result.valid === false) result.ok = false;
  return result;
}

async function run() {
  let result: Record<string, unknown>;
  try {
    const parsed = parseArgs(argv, commands, catalogData);
    words.push(...parsed.words);
    Object.assign(flags, parsed.flags);
    if (expert) await bindArguments(flags);
    const data = await main();
    result = { ok: true, traceId, ...data };
    if (expert && !direct) result = sessionReceipt(result);
    if (!result.ok) process.exitCode = 4;
    if (flags.out) {
      const dest = path.resolve(String(flags.out));
      try {
        await fs.writeFile(dest, JSON.stringify(result, null, 2) + "\n", {
          flag: "wx",
        });
        const {
          ok,
          traceId,
          summary,
          issues,
          warnings,
          next,
          sourceOutcome,
          gap,
          manifest,
          results,
          inputCount,
          outputCount,
          format,
          outputPath,
          outcome,
          valid,
          seedCount,
          root,
          total,
          downloadProgress,
          nextOffset,
        } = result;
        result = {
          ok,
          traceId,
          summary,
          issues,
          warnings,
          next,
          sourceOutcome,
          gap,
          manifest,
          detailsPath: dest,
          inputCount,
          outputCount,
          format,
          outputPath,
          outcome,
          valid,
          seedCount,
          root,
          total,
          downloadProgress,
          nextOffset,
          review: Array.isArray(results)
            ? results.filter((r) => r.issue)
            : undefined,
        };
      } catch (e) {
        process.exitCode = 5;
        result = {
          ...result,
          operationSucceeded: result.ok,
          ok: false,
          deliveryError: String(e),
        };
      }
    }
  } catch (e) {
    const error = e as Error & {
      code?: string;
      details?: unknown;
      traceId?: string;
    };
    process.exitCode = error.code && error.code !== "VALIDATION_ERROR" ? 3 : 2;
    result = {
      ok: false,
      traceId: error.traceId ?? traceId,
      error: {
        code: error.code ?? "INVALID_COMMAND",
        message: error.message,
        details: error.details,
      },
    };
  }
  if (
    !expert && result.traceId === traceId &&
    !flags.help &&
    !flags.version &&
    words[0] !== "doctor" && words[0] !== "schema" &&
    words.length
  )
    await logEvent({ traceId, operation: words[0], ok: result.ok }).catch(
      () => {
        result.traceWarning = "诊断记录写入失败";
      },
    );
  console.log(
    (flags.json ?? argv.includes("--json"))
      ? JSON.stringify(result)
      : (result.help ?? JSON.stringify(result, null, 2)),
  );
}
void run();
