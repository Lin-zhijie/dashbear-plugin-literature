import { execFile, execFileSync } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const LITERATURE_SERVER_NAME = "dashbear-plugin-literature";
export const LITERATURE_TOKEN_ENV = "DASHBEAR_LITERATURE_KERNEL_TOKEN";
export const LITERATURE_DSH_ENTRY_ID = "dashbear-plugin-literature";
const DSH_PLUGIN_NAME = "@deepseek-ai/dsh-mcp-client";
const DSH_BEGIN = "# >>> dashbear-plugin-literature (文献台管理维护，勿手工修改) >>>";
const DSH_END = "# <<< dashbear-plugin-literature <<<";

export interface LiteratureReadinessProbe {
  ready: boolean;
  stage: "initialize" | "tools/list" | "tools/call" | "complete";
  protocolVersion?: string;
  toolCount?: number;
  message: string;
}

export interface LiteratureClientStatus {
  client: "codex" | "dsh" | "mcode" | "antigravity";
  serverName: string;
  registered: boolean;
  ready: boolean;
  ok: boolean;
  writable: boolean;
  endpoint: string;
  configPath?: string;
  headerState?: "token" | "placeholder" | "mismatch" | "missing";
  connectivity: LiteratureReadinessProbe;
  message: string;
  checkedAt: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function writeFileAtomic(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
    await fs.rename(tmp, target);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function runCmd(
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync(command, args, {
      cwd: options.cwd,
      timeout: options.timeout ?? 12_000,
      windowsHide: true,
    });
    return { code: 0, stdout: String(res.stdout ?? ""), stderr: String(res.stderr ?? "") };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: String(e.stdout ?? ""),
      stderr: String(e.stderr ?? e.message ?? ""),
    };
  }
}

export async function ensureLiteratureEnvToken(token: string): Promise<{ ok: boolean; message: string }> {
  process.env[LITERATURE_TOKEN_ENV] = token;
  if (process.platform !== "win32" || process.env.DASHBEAR_LITERATURE_SKIP_USER_ENV === "1") {
    return { ok: true, message: `已在当前会话设置 ${LITERATURE_TOKEN_ENV}` };
  }
  const script = `[Environment]::SetEnvironmentVariable('${LITERATURE_TOKEN_ENV}', $env:${LITERATURE_TOKEN_ENV}, 'User')`;
  const res = await runCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  return res.code === 0
    ? { ok: true, message: `已更新用户环境变量 ${LITERATURE_TOKEN_ENV}` }
    : { ok: false, message: `更新 ${LITERATURE_TOKEN_ENV} 失败：${res.stderr.trim() || "未知错误"}` };
}

export async function clearLiteratureEnvToken(): Promise<{ ok: boolean; message: string }> {
  delete process.env[LITERATURE_TOKEN_ENV];
  if (process.platform !== "win32" || process.env.DASHBEAR_LITERATURE_SKIP_USER_ENV === "1") {
    return { ok: true, message: `已清除当前会话 ${LITERATURE_TOKEN_ENV}` };
  }
  const script = `[Environment]::SetEnvironmentVariable('${LITERATURE_TOKEN_ENV}', $null, 'User')`;
  const res = await runCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  return { ok: res.code === 0, message: res.code === 0 ? `已清除用户环境变量 ${LITERATURE_TOKEN_ENV}` : res.stderr.trim() };
}

async function mcpRpc(
  endpoint: string,
  token: string,
  method: string,
  params: Record<string, unknown>,
  protocolVersion?: string,
): Promise<{ status: number; body: Record<string, unknown> | undefined; raw: string }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
  };
  if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8_000),
  });
  const raw = await response.text();
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    const dataLine = raw.split(/\r?\n/).find(line => line.startsWith("data:"));
    if (dataLine) {
      try {
        parsed = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
      } catch {
        parsed = undefined;
      }
    }
  }
  return { status: response.status, body: parsed, raw };
}

/**
 * Independent MCP readiness probe against the literature kernel's own endpoint.
 * Verifies initialize -> tools/list -> tools/call(literature_get_guidance).
 */
export async function probeLiteratureMcpReadiness(endpoint: string, token: string): Promise<LiteratureReadinessProbe> {
  try {
    const init = await mcpRpc(endpoint, token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "dashbear-plugin-literature-probe", version: "0.2.0" },
    });
    if (init.status !== 200 || !init.body || !isPlainObject(init.body.result)) {
      return {
        ready: false,
        stage: "initialize",
        message: `HTTP ${init.status}：${init.raw.slice(0, 180)}`,
      };
    }
    const negotiated = typeof init.body.result.protocolVersion === "string"
      ? init.body.result.protocolVersion
      : "2025-06-18";

    const listed = await mcpRpc(endpoint, token, "tools/list", {}, negotiated);
    const tools = isPlainObject(listed.body?.result) && Array.isArray(listed.body.result.tools)
      ? listed.body.result.tools
      : undefined;
    if (listed.status !== 200 || !tools || tools.length === 0) {
      return {
        ready: false,
        stage: "tools/list",
        protocolVersion: negotiated,
        message: "无法获取文献台工具列表",
      };
    }

    const called = await mcpRpc(endpoint, token, "tools/call", {
      name: "literature_get_guidance",
      arguments: { category: "bootstrap" },
    }, negotiated);
    if (called.status !== 200 || !isPlainObject(called.body?.result) || called.body.result.isError === true) {
      return {
        ready: false,
        stage: "tools/call",
        protocolVersion: negotiated,
        toolCount: tools.length,
        message: "literature_get_guidance(bootstrap) 调用失败",
      };
    }

    return {
      ready: true,
      stage: "complete",
      protocolVersion: negotiated,
      toolCount: tools.length,
      message: `协议握手、工具发现及调用成功（${negotiated}，${tools.length} 个工具）`,
    };
  } catch (error) {
    return {
      ready: false,
      stage: "initialize",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

// ── Codex ──────────────────────────────────────────────────────────────────

function resolveCodexCmd(): { kind: "exe" | "cmd"; path: string } {
  if (process.env.DASHBEAR_LITERATURE_CODEX_EXE) {
    return /\.cmd$/i.test(process.env.DASHBEAR_LITERATURE_CODEX_EXE)
      ? { kind: "cmd", path: process.env.DASHBEAR_LITERATURE_CODEX_EXE }
      : { kind: "exe", path: process.env.DASHBEAR_LITERATURE_CODEX_EXE };
  }
  if (process.platform === "win32") {
    const whereExe = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe");
    try {
      const matches = execFileSync(whereExe, ["codex"], { encoding: "utf8", windowsHide: true, timeout: 2_000 })
        .split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const exe = matches.find(s => /\.exe$/i.test(s));
      if (exe && existsSync(exe)) return { kind: "exe", path: exe };
    } catch {
      // fall through
    }
    const shim = path.join(process.env.APPDATA ?? "", "npm", "codex.cmd");
    if (existsSync(shim)) return { kind: "cmd", path: shim };
    throw new Error("未找到 Codex CLI");
  }
  return { kind: "exe", path: "codex" };
}

async function runCodex(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const inv = resolveCodexCmd();
    if (inv.kind === "exe") return runCmd(inv.path, args);
    const quote = (v: string) => `"${v.replaceAll('"', '""')}"`;
    const line = `call "${inv.path.replaceAll('"', '""')}" ${args.map(quote).join(" ")}`;
    return runCmd(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", line]);
  } catch (error) {
    return { code: 1, stdout: "", stderr: error instanceof Error ? error.message : String(error) };
  }
}

export async function inspectLiteratureCodex(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const existing = await runCodex(["mcp", "get", LITERATURE_SERVER_NAME]);
  const registered = existing.code === 0
    && existing.stdout.includes(`url: ${endpoint}`)
    && existing.stdout.includes(`bearer_token_env_var: ${LITERATURE_TOKEN_ENV}`);
  const connectivity = await probeLiteratureMcpReadiness(endpoint, token);
  return {
    client: "codex",
    serverName: LITERATURE_SERVER_NAME,
    registered,
    ready: connectivity.ready,
    ok: registered && connectivity.ready,
    writable: true,
    endpoint,
    connectivity,
    message: registered
      ? connectivity.ready
        ? `Codex 已登记 ${LITERATURE_SERVER_NAME}；${connectivity.message}`
        : `Codex 已登记 ${LITERATURE_SERVER_NAME}；探测失败：${connectivity.message}`
      : existing.code === 0
        ? `Codex 已存在 ${LITERATURE_SERVER_NAME} 但端点不一致`
        : "Codex 尚未登记文献台 MCP",
    checkedAt: new Date().toISOString(),
  };
}

export async function registerLiteratureCodex(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  await ensureLiteratureEnvToken(token);
  await runCodex(["mcp", "remove", LITERATURE_SERVER_NAME]);
  const added = await runCodex([
    "mcp", "add", LITERATURE_SERVER_NAME,
    "--url", endpoint,
    "--bearer-token-env-var", LITERATURE_TOKEN_ENV,
  ]);
  if (added.code !== 0) {
    const connectivity = await probeLiteratureMcpReadiness(endpoint, token);
    return {
      client: "codex",
      serverName: LITERATURE_SERVER_NAME,
      registered: false,
      ready: connectivity.ready,
      ok: false,
      writable: true,
      endpoint,
      connectivity,
      message: added.stderr.trim() || added.stdout.trim() || "Codex 登记失败",
      checkedAt: new Date().toISOString(),
    };
  }
  return inspectLiteratureCodex(endpoint, token);
}

export async function unregisterLiteratureCodex(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  await runCodex(["mcp", "remove", LITERATURE_SERVER_NAME]);
  await clearLiteratureEnvToken();
  return inspectLiteratureCodex(endpoint, token);
}

// ── DeepSeek Harness ───────────────────────────────────────────────────────

function dshPatchPath(): string {
  const home = path.resolve(process.env.DASHBEAR_LITERATURE_DSH_HOME ?? process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"));
  return path.join(home, "cordis.patch.yml");
}

function renderDshBlock(endpoint: string): string {
  return [
    DSH_BEGIN,
    "- insert:",
    `    - id: ${LITERATURE_DSH_ENTRY_ID}`,
    `      name: '${DSH_PLUGIN_NAME}'`,
    "      config:",
    `        serverName: ${LITERATURE_SERVER_NAME}`,
    "        transport: streamable-http",
    `        url: ${endpoint}`,
    "        headers:",
    `          Authorization: !!js '\`Bearer \${process.env.${LITERATURE_TOKEN_ENV}}\`'`,
    DSH_END,
  ].join("\n");
}

function findDshSpan(content: string): { start: number; end: number } | undefined {
  const start = content.indexOf(DSH_BEGIN);
  if (start === -1) return undefined;
  const end = content.indexOf(DSH_END, start);
  if (end === -1) return undefined;
  return { start, end: end + DSH_END.length };
}

export async function inspectLiteratureDsh(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = dshPatchPath();
  const content = await fs.readFile(target, "utf8").catch(() => "");
  const span = findDshSpan(content);
  const block = span ? content.slice(span.start, span.end) : "";
  const registered = span !== undefined && block.includes(`url: ${endpoint}`) && block.includes(`serverName: ${LITERATURE_SERVER_NAME}`);
  const connectivity = await probeLiteratureMcpReadiness(endpoint, token);
  return {
    client: "dsh",
    serverName: LITERATURE_SERVER_NAME,
    registered,
    ready: connectivity.ready,
    ok: registered && connectivity.ready,
    writable: true,
    endpoint,
    configPath: target,
    connectivity,
    message: registered
      ? connectivity.ready
        ? `DeepSeek Harness 已登记 ${LITERATURE_SERVER_NAME}；${connectivity.message}`
        : `DeepSeek Harness 已登记；探测失败：${connectivity.message}`
      : `DeepSeek Harness 尚未登记 ${LITERATURE_SERVER_NAME}`,
    checkedAt: new Date().toISOString(),
  };
}

export async function registerLiteratureDsh(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  await ensureLiteratureEnvToken(token);
  const target = dshPatchPath();
  const content = await fs.readFile(target, "utf8").catch(() => "");
  const span = findDshSpan(content);
  const block = renderDshBlock(endpoint);
  const next = span
    ? content.slice(0, span.start) + block + content.slice(span.end)
    : `${content.trimEnd()}${content.trim() ? "\n\n" : ""}${block}\n`;
  await writeFileAtomic(target, next);
  return inspectLiteratureDsh(endpoint, token);
}

export async function unregisterLiteratureDsh(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = dshPatchPath();
  const content = await fs.readFile(target, "utf8").catch(() => "");
  const span = findDshSpan(content);
  if (span) {
    const rest = (content.slice(0, span.start) + content.slice(span.end)).trim();
    if (!rest) await fs.rm(target, { force: true });
    else await writeFileAtomic(target, `${rest}\n`);
  }
  return inspectLiteratureDsh(endpoint, token);
}

// ── Antigravity ────────────────────────────────────────────────────────────

function antigravityConfigPath(): string {
  return path.resolve(
    process.env.DASHBEAR_LITERATURE_ANTIGRAVITY_MCP_CONFIG ?? path.join(os.homedir(), ".gemini", "config", "mcp_config.json"),
  );
}

function checkAuthHeader(entry: Record<string, unknown>, token: string): "token" | "placeholder" | "mismatch" | "missing" {
  const headers = isPlainObject(entry.headers) ? entry.headers : undefined;
  if (!headers) return "missing";
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "authorization" && typeof v === "string") {
      if (v.includes("${")) return "placeholder";
      return v === `Bearer ${token}` ? "token" : "mismatch";
    }
  }
  return "missing";
}

export async function inspectLiteratureAntigravity(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = antigravityConfigPath();
  const connectivity = await probeLiteratureMcpReadiness(endpoint, token);
  let root: Record<string, unknown> = {};
  let exists = false;
  let invalid = false;
  try {
    const raw = await fs.readFile(target, "utf8");
    exists = true;
    if (raw.trim()) {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
      if (isPlainObject(parsed)) root = parsed;
      else invalid = true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") invalid = true;
  }
  const servers = isPlainObject(root.mcpServers) ? root.mcpServers : {};
  const entry = isPlainObject(servers[LITERATURE_SERVER_NAME]) ? servers[LITERATURE_SERVER_NAME] : undefined;
  const entryUrl = typeof entry?.url === "string" ? entry.url : (typeof entry?.serverUrl === "string" ? entry.serverUrl : undefined);
  const registered = Boolean(entry && entryUrl === endpoint && entry.disabled !== true);
  const headerState = entry ? checkAuthHeader(entry, token) : "missing";
  return {
    client: "antigravity",
    serverName: LITERATURE_SERVER_NAME,
    registered,
    ready: connectivity.ready,
    ok: registered && headerState === "token" && connectivity.ready,
    writable: true,
    endpoint,
    configPath: target,
    headerState,
    connectivity,
    message: invalid
      ? `Antigravity 配置文件无法解析：${target}`
      : !exists || !entry
        ? `Antigravity 尚未登记 ${LITERATURE_SERVER_NAME}`
        : !registered
          ? `Antigravity 已登记 ${LITERATURE_SERVER_NAME} 但端点或启用状态不一致`
          : headerState !== "token"
            ? "Antigravity 请求头 token 与当前文献台不一致，请点击「接入」同步"
            : connectivity.ready
              ? `Antigravity 已登记 ${LITERATURE_SERVER_NAME}；${connectivity.message}`
              : `Antigravity 已登记；探测失败：${connectivity.message}`,
    checkedAt: new Date().toISOString(),
  };
}

export async function registerLiteratureAntigravity(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = antigravityConfigPath();
  let root: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(target, "utf8");
    if (raw.trim()) {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
      if (!isPlainObject(parsed)) throw new Error(`Antigravity 配置文件不是 JSON 对象：${target}`);
      root = parsed;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const servers = isPlainObject(root.mcpServers) ? root.mcpServers : {};
  const nextRoot = {
    ...root,
    mcpServers: {
      ...servers,
      [LITERATURE_SERVER_NAME]: {
        url: endpoint,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  };
  await writeFileAtomic(target, `${JSON.stringify(nextRoot, null, 2)}\n`);
  return inspectLiteratureAntigravity(endpoint, token);
}

export async function unregisterLiteratureAntigravity(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = antigravityConfigPath();
  try {
    const raw = await fs.readFile(target, "utf8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed.mcpServers) && LITERATURE_SERVER_NAME in parsed.mcpServers) {
      const nextServers = { ...parsed.mcpServers };
      delete nextServers[LITERATURE_SERVER_NAME];
      await writeFileAtomic(target, `${JSON.stringify({ ...parsed, mcpServers: nextServers }, null, 2)}\n`);
    }
  } catch {
    // ignore missing
  }
  return inspectLiteratureAntigravity(endpoint, token);
}

// ── MiniMax Code (read-only inspect + copyable snippet) ────────────────────

function mcodeConfigPath(): string {
  return path.resolve(process.env.DASHBEAR_LITERATURE_MCODE_MCP_CONFIG ?? path.join(os.homedir(), ".minimax", "mcp.json"));
}

export function literatureMcpSnippet(endpoint: string, token: string): string {
  return JSON.stringify({
    mcpServers: {
      [LITERATURE_SERVER_NAME]: {
        type: "streamable-http",
        url: endpoint,
        headers: { Authorization: `Bearer ${token}` },
        enabled: true,
        description: "文献台文献检索、精读与领域简报 MCP",
      },
    },
  }, null, 2);
}

export async function inspectLiteratureMcode(endpoint: string, token: string): Promise<LiteratureClientStatus> {
  const target = mcodeConfigPath();
  const connectivity = await probeLiteratureMcpReadiness(endpoint, token);
  let servers: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(target, "utf8");
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed.mcpServers)) servers = parsed.mcpServers;
  } catch {
    // missing or unreadable
  }
  const entry = isPlainObject(servers[LITERATURE_SERVER_NAME]) ? servers[LITERATURE_SERVER_NAME] : undefined;
  const registered = Boolean(entry && entry.url === endpoint && entry.enabled !== false);
  const headerState = entry ? checkAuthHeader(entry, token) : "missing";
  return {
    client: "mcode",
    serverName: LITERATURE_SERVER_NAME,
    registered,
    ready: connectivity.ready,
    ok: registered && headerState === "token" && connectivity.ready,
    writable: false,
    endpoint,
    configPath: target,
    headerState,
    connectivity,
    message: registered
      ? connectivity.ready
        ? `MiniMax Code 已登记 ${LITERATURE_SERVER_NAME}；${connectivity.message}`
        : `MiniMax Code 已登记；探测失败：${connectivity.message}`
      : "MiniMax Code 未登记 dashbear-plugin-literature；请复制接入片段在 MCode 中粘贴保存",
    checkedAt: new Date().toISOString(),
  };
}

export async function inspectAllLiteratureClients(endpoint: string, token: string): Promise<LiteratureClientStatus[]> {
  return Promise.all([
    inspectLiteratureCodex(endpoint, token),
    inspectLiteratureDsh(endpoint, token),
    inspectLiteratureMcode(endpoint, token),
    inspectLiteratureAntigravity(endpoint, token),
  ]);
}
