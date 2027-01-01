import fs from "node:fs/promises";
import path from "node:path";
import { within } from "../library/storage.js";

type Flags = Record<string, string | number | boolean | string[]>;
const {
  DASHBEAR_EXPERT_ROOT: root,
  DASHBEAR_EXPERT_PLUGIN: plugin,
  DASHBEAR_EXPERT_TOPIC_ROOT: topic,
  DASHBEAR_EXPERT_RESIDENT_ROOT: resident,
  DASHBEAR_EXPERT_RUN_ROOTS: linked,
} = process.env;
export const direct = topic !== undefined || resident !== undefined;
export const expert = direct || root !== undefined || plugin !== undefined;

function sessionRoot() {
  if (!root || !path.isAbsolute(root) || plugin !== "literature")
    throw Error("缺少有效的文献工作区");
  return root;
}

export function assignedRoot() {
  if (!direct) return path.join(sessionRoot(), "work");
  if (!topic || !path.isAbsolute(topic) || !resident || !path.isAbsolute(resident) ||
      path.relative(path.join(topic, "literature"), resident))
    throw Error("文献目录与课题不匹配");
  return topic;
}

function inside(parent: string, file: string) {
  const rel = path.relative(parent, file);
  return !!rel && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

async function sessionFile(name: string, write = false) {
  const session = sessionRoot();
  const file = path.resolve(session, name);
  let base = session;
  if (direct && !inside(session, file)) {
    base = assignedRoot();
    const runs: unknown = JSON.parse(linked ?? "[]");
    if (!Array.isArray(runs) || ![resident, ...runs].some(dir =>
      typeof dir === "string" && path.isAbsolute(dir) && inside(base, dir) && inside(dir, file)))
      throw Error("请使用会话目录、课题文献目录或关联 Run 内的文件");
  }
  const parts = path.relative(base, file).split(path.sep);
  if (!parts[0] || (!direct && !["work", "output", ...(write ? [] : ["input"])].includes(parts[0])) ||
      parts.some(s => /[:]|[. ]$/.test(s))) throw Error("请使用有效的文件路径");
  return within(base, ...parts);
}

export async function bindArguments(flags: Flags) {
  const session = sessionRoot();
  const work = assignedRoot();
  if (!(await fs.lstat(session)).isDirectory() ||
      !(await fs.lstat(work)).isDirectory()) throw Error("文献工作区不可用");
  await within(work, "literature", "papers");
  for (const key of ["root", "library"]) {
    const supplied = flags[key];
    const target = key === "root" ? work : path.join(work, "literature");
    if (supplied && path.relative(target, path.resolve(session, String(supplied))))
      throw Error("不能切换文献工作区");
  }
  if ((!direct && (flags.run || flags.discoveredInRun)) || flags.mode === "reference") throw Error("当前工作库不支持该选项");
  for (const key of ["file", "expect", "from", "rule", "auto", "input", "output", "out"]) {
    const value = flags[key];
    if (typeof value === "string" && !(value === "-" && ["from", "input", "rule", "auto", "expect"].includes(key)))
      flags[key] = await sessionFile(value, key === "out" || key === "output");
  }
  // No shared browser profile, reference map, active library or diagnostic log.
  const privateRoot = direct ? session : work;
  for (const name of ["browser-profile", "tmp", "references", "logs/cli.ndjson"])
    await within(privateRoot, ".literature", name);
  process.env.DASHBEAR_LITERATURE_CONFIG = path.join(privateRoot, ".literature", "config.json");
}

// JSON inputs may supply paths even when no equivalent switch was passed.
export async function bindPayload(value: unknown): Promise<void> {
  if (!value || typeof value !== "object") return;
  for (const [key, field] of Object.entries(value)) {
    if (["workspaceRoot", "topicId"].includes(key) ||
        (!direct && ["runId", "discoveredInRun", "decidedInRun", "run"].includes(key)))
      throw Error("文件含不适用于本次工作的参数");
    if (typeof field === "string" && ["outputPath", "pdfPath"].includes(key))
      (value as Record<string, unknown>)[key] = await sessionFile(field, key === "outputPath");
    else if (field && typeof field === "object") await bindPayload(field);
  }
}

// Legacy hosts omit coordination metadata from receipts.
export function sessionReceipt(data: Record<string, unknown>) {
  const privateFields = new Set(["topicId", "scopeId", "runId", "discoveredInRun", "decidedInRun"]);
  return JSON.parse(JSON.stringify(data, (key, value) => privateFields.has(key) ? undefined : value));
}
