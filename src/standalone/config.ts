import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface LiteratureConfigFile {
  host: "127.0.0.1";
  port: number;
  token: string;
  activeWorkspace: string;
  workspaces: string[];
  traceLogPath?: string;
}

export interface ResolvedLiteratureConfig {
  configPath: string;
  dataDir: string;
  host: "127.0.0.1";
  port: number;
  endpoint: string;
  token: string;
  activeWorkspace: string;
  workspaces: string[];
  traceLogPath: string;
}

export function defaultLiteratureDataDir(): string {
  const base = process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share");
  return path.join(base, "DashBearLiterature");
}

export function defaultLiteratureConfigPath(): string {
  return path.resolve(process.env.DASHBEAR_LITERATURE_CONFIG ?? path.join(defaultLiteratureDataDir(), "config.json"));
}

async function writeAtomic(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined);
  }
}

export async function ensureLiteratureConfig(options: {
  configPath?: string;
  defaultWorkspace?: string;
  port?: number;
} = {}): Promise<ResolvedLiteratureConfig> {
  const target = path.resolve(options.configPath ?? defaultLiteratureConfigPath());
  const dataDir = path.dirname(target);
  let parsed: Partial<LiteratureConfigFile> | undefined;

  try {
    const raw = await fs.readFile(target, "utf8");
    parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as Partial<LiteratureConfigFile>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const fallbackRoot = path.resolve(options.defaultWorkspace ?? process.cwd());
  const token = typeof parsed?.token === "string" && parsed.token.length >= 24
    ? parsed.token
    : randomBytes(32).toString("hex");
  const port = typeof options.port === "number"
    ? options.port
    : (typeof parsed?.port === "number" && parsed.port >= 0 && parsed.port <= 65535 ? parsed.port : 37631);

  const workspacesSet = new Map<string, string>();
  const seedList = [
    ...(Array.isArray(parsed?.workspaces) ? parsed.workspaces : []),
    ...(typeof parsed?.activeWorkspace === "string" ? [parsed.activeWorkspace] : []),
    ...(options.defaultWorkspace ? [options.defaultWorkspace] : []),
  ];
  if (seedList.length === 0) seedList.push(fallbackRoot);
  for (const item of seedList) {
    if (typeof item !== "string" || !item.trim()) continue;
    const resolved = path.resolve(item);
    workspacesSet.set(resolved.toLowerCase(), resolved);
  }
  const workspaces = [...workspacesSet.values()];
  const requestedActive = options.defaultWorkspace
    ? path.resolve(options.defaultWorkspace)
    : (typeof parsed?.activeWorkspace === "string" ? path.resolve(parsed.activeWorkspace) : workspaces[0]!);
  const activeWorkspace = workspaces.find(w => w.toLowerCase() === requestedActive.toLowerCase()) ?? workspaces[0]!;
  const traceLogPath = path.resolve(
    dataDir,
    typeof parsed?.traceLogPath === "string" && parsed.traceLogPath ? parsed.traceLogPath : path.join("logs", "literature-trace.ndjson"),
  );

  const nextFile: LiteratureConfigFile = {
    host: "127.0.0.1",
    port: port === 0 ? 37631 : port,
    token,
    activeWorkspace,
    workspaces,
    traceLogPath,
  };
  if (parsed === undefined || parsed.token !== token) {
    await writeAtomic(target, `${JSON.stringify(nextFile, null, 2)}\n`);
  }

  return {
    configPath: target,
    dataDir,
    host: "127.0.0.1",
    port,
    endpoint: `http://127.0.0.1:${port}/mcp`,
    token,
    activeWorkspace,
    workspaces,
    traceLogPath,
  };
}

export async function saveLiteratureWorkspaces(
  config: ResolvedLiteratureConfig,
  nextWorkspaces: string[],
  nextActive: string,
): Promise<ResolvedLiteratureConfig> {
  const unique = new Map<string, string>();
  for (const dir of nextWorkspaces) {
    const resolved = path.resolve(dir);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (!stat || !stat.isDirectory()) {
      throw new Error(`工作目录不存在或不是文件夹：${resolved}`);
    }
    unique.set(resolved.toLowerCase(), resolved);
  }
  const workspaces = [...unique.values()];
  if (workspaces.length === 0) throw new Error("至少需要保留一个工作目录");
  const resolvedActive = path.resolve(nextActive);
  const activeWorkspace = workspaces.find(w => w.toLowerCase() === resolvedActive.toLowerCase()) ?? workspaces[0]!;

  const file: LiteratureConfigFile = {
    host: config.host,
    port: config.port,
    token: config.token,
    activeWorkspace,
    workspaces,
    traceLogPath: config.traceLogPath,
  };
  await writeAtomic(config.configPath, `${JSON.stringify(file, null, 2)}\n`);
  return {
    ...config,
    workspaces,
    activeWorkspace,
  };
}
