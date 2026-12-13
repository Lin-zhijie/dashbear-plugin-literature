import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, promises as fs } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type {
  PluginCallerIdentity,
  PluginTraceEvent,
  PluginTraceSink,
  WorkspaceScope,
} from "../types/plugin-contract.js";
import { LiteratureService } from "../application/literature-service.js";
import { handleLiteratureBridgeAction } from "../bridge/actions.js";
import { assertInside } from "../core/filesystem.js";
import { checkLiteratureRuntime } from "../core/runtime-check.js";
import { LITERATURE_MANIFEST, LITERATURE_TOOL_NAMES } from "../manifest.js";
import { registerLiteratureTools } from "../mcp/literature-tools.js";
import {
  literatureMcpSnippet,
  inspectAllLiteratureClients,
  inspectLiteratureAntigravity,
  inspectLiteratureCodex,
  inspectLiteratureDsh,
  inspectLiteratureMcode,
  probeLiteratureMcpReadiness,
  registerLiteratureAntigravity,
  registerLiteratureCodex,
  registerLiteratureDsh,
  unregisterLiteratureAntigravity,
  unregisterLiteratureCodex,
  unregisterLiteratureDsh,
} from "./client-registration.js";
import {
  ensureLiteratureConfig,
  saveLiteratureWorkspaces,
  type ResolvedLiteratureConfig,
} from "./config.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".woff2": "font/woff2",
};

function resolveUiDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../dist-ui"),
    path.resolve(here, "../dist-ui"),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, "index.html"))) return dir;
  }
  return candidates[0]!;
}

class LiteratureJsonlTraceSink implements PluginTraceSink {
  private readonly recent: PluginTraceEvent[] = [];

  constructor(private readonly filePath: string) {}

  async write(event: PluginTraceEvent): Promise<void> {
    this.recent.unshift(event);
    if (this.recent.length > 100) this.recent.length = 100;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(event)}\n`, "utf8").catch(() => undefined);
  }

  listRecent(limit = 50): PluginTraceEvent[] {
    return this.recent.slice(0, limit);
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > 4 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  return parsed as Record<string, unknown>;
}

function safeTokenEquals(expected: string, candidate: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(candidate).digest();
  return timingSafeEqual(a, b);
}

function openPathInOs(target: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      execFile("cmd.exe", ["/c", "start", "", target], { windowsHide: true }, err => (err ? reject(err) : resolve()));
      return;
    }
    const opener = process.platform === "darwin" ? "open" : "xdg-open";
    execFile(opener, [target], err => (err ? reject(err) : resolve()));
  });
}

export interface RunningLiteratureServer {
  server: Server;
  port: number;
  endpoint: string;
  uiUrl: string;
  config: ResolvedLiteratureConfig;
  close(): Promise<void>;
}

export async function startLiteratureStandaloneServer(options: {
  configPath?: string;
  defaultWorkspace?: string;
  port?: number;
  uiDistDir?: string;
} = {}): Promise<RunningLiteratureServer> {
  let config = await ensureLiteratureConfig(options);
  const traceSink = new LiteratureJsonlTraceSink(config.traceLogPath);
  const uiDistDir = options.uiDistDir ?? resolveUiDistDir();

  const currentScope = (): WorkspaceScope => ({
    scopeId: config.activeWorkspace,
    workspaceRoot: config.activeWorkspace,
    displayName: path.basename(config.activeWorkspace) || config.activeWorkspace,
  });

  const resolveScope = async (
    input: { topicId?: string; workspaceRoot?: string },
    caller: PluginCallerIdentity,
  ): Promise<WorkspaceScope> => {
    const requested = input.workspaceRoot ? path.resolve(input.workspaceRoot) : config.activeWorkspace;
    let allowed = false;
    for (const root of caller.allowedRoots) {
      try {
        assertInside(root, requested);
        allowed = true;
        break;
      } catch {
        // continue
      }
    }
    if (!allowed && caller.allowedRoots.length > 0) {
      throw new Error(`工作目录不在授权范围内：${requested}`);
    }
    return {
      scopeId: requested,
      workspaceRoot: requested,
      displayName: path.basename(requested) || requested,
    };
  };

  const literatureService = new LiteratureService({
    mode: "standalone",
    resolveScope,
    downloadRuntime: {
      profileRoot: path.join(config.dataDir, "browser-profile"),
    },
  });

  const mcpHandler = createMcpHandler(
    () => {
      const server = new McpServer(
        { name: "dashbear-plugin-literature", version: LITERATURE_MANIFEST.version },
        {
          maxToolInputElements: 10_000,
          instructions: [
            "DashBear 文献台是独立的学术文献检索、精读落盘与领域简报 MCP 小核。",
            "首次开展文献调研、下载或精读前，请调用 literature_get_guidance(category=\"bootstrap\") 获取完整工作哲学、目录约定与学科顶会顶刊导航。",
            "论文正文与精读报告统一存放在 <工作区>/literature/papers/[<group>/]<key>/，领域简报存放在 <工作区>/literature/briefings/。",
          ].join("\n"),
        },
      );
      const caller: PluginCallerIdentity = {
        id: "dashbear-plugin-literature-agent",
        kind: "external-agent",
        allowedRoots: config.workspaces,
      };
      registerLiteratureTools(server, {
        caller,
        service: literatureService,
        traceSink,
        mode: "standalone",
        resolveScope,
      });
      return server;
    },
    {
      legacy: "stateless",
      responseMode: "auto",
      maxRequestBodySize: 1_048_576,
    },
  );

  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    maxRequestBodySize: 1_048_576,
    onerror: error => console.error("文献台 MCP HTTP error", error),
  });
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  function literatureInsideActive(relativePath: string): string {
    const litRoot = path.resolve(config.activeWorkspace, "literature");
    const norm = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
    const target = norm.startsWith("literature/")
      ? path.resolve(config.activeWorkspace, norm)
      : path.resolve(litRoot, norm);
    return assertInside(litRoot, target);
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (!validateHost(req, res)) return;
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${config.port || 80}`);
      const pathname = url.pathname;

      // 1. Standalone Streamable HTTP MCP endpoint (Bearer token protected)
      if (pathname === "/mcp") {
        if (!validateOrigin(req, res)) return;
        const auth = req.headers.authorization ?? "";
        const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
        if (!match?.[1] || !safeTokenEquals(config.token, match[1].trim())) {
          res.writeHead(401, {
            "content-type": "application/json; charset=utf-8",
            "www-authenticate": "Bearer",
          });
          res.end(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid Bearer token" } }));
          return;
        }
        await nodeMcpHandler(
          req as unknown as Parameters<typeof nodeMcpHandler>[0],
          res as unknown as Parameters<typeof nodeMcpHandler>[1],
        );
        return;
      }

      // 2. Local Showcase UI Bridge & Management APIs (loopback-only)
      try {
        if (pathname === "/api/state" && req.method === "GET") {
          const runtime = await checkLiteratureRuntime();
          sendJson(res, 200, {
            name: LITERATURE_MANIFEST.standaloneName,
            version: LITERATURE_MANIFEST.version,
            endpoint: config.endpoint,
            uiUrl: `http://127.0.0.1:${config.port}/`,
            configPath: config.configPath,
            scope: currentScope(),
            workspaces: config.workspaces.map(w => ({
              scopeId: w,
              workspaceRoot: w,
              displayName: path.basename(w) || w,
            })),
            tools: [...LITERATURE_TOOL_NAMES],
            runtime,
            traces: traceSink.listRecent(40),
          });
          return;
        }

        if (pathname === "/api/workspaces/active" && req.method === "POST") {
          const body = await readJsonBody(req);
          const next = typeof body.workspaceRoot === "string" ? body.workspaceRoot.trim() : "";
          if (!next) return sendJson(res, 400, { error: "缺少 workspaceRoot" });
          config = await saveLiteratureWorkspaces(config, [...config.workspaces, next], next);
          sendJson(res, 200, { scope: currentScope(), workspaces: config.workspaces });
          return;
        }

        if (pathname === "/api/workspaces/add" && req.method === "POST") {
          const body = await readJsonBody(req);
          const dir = typeof body.workspaceRoot === "string" ? body.workspaceRoot.trim() : "";
          if (!dir) return sendJson(res, 400, { error: "缺少 workspaceRoot" });
          config = await saveLiteratureWorkspaces(config, [...config.workspaces, dir], body.activate === false ? config.activeWorkspace : dir);
          sendJson(res, 200, { scope: currentScope(), workspaces: config.workspaces });
          return;
        }

        if (pathname === "/api/workspaces/remove" && req.method === "POST") {
          const body = await readJsonBody(req);
          const dir = typeof body.workspaceRoot === "string" ? path.resolve(body.workspaceRoot) : "";
          const remaining = config.workspaces.filter(w => w.toLowerCase() !== dir.toLowerCase());
          config = await saveLiteratureWorkspaces(config, remaining, config.activeWorkspace);
          sendJson(res, 200, { scope: currentScope(), workspaces: config.workspaces });
          return;
        }

        if (pathname === "/api/bridge/invoke" && req.method === "POST") {
          const body = await readJsonBody(req);
          const action = typeof body.action === "string" ? body.action : "";
          const result = await handleLiteratureBridgeAction(currentScope(), action, body.payload, "standalone");
          sendJson(res, 200, result);
          return;
        }

        if (pathname === "/api/bridge/fs/read" && req.method === "POST") {
          const body = await readJsonBody(req);
          const rel = typeof body.relativePath === "string" ? body.relativePath : "";
          const target = literatureInsideActive(rel);
          try {
            const content = await fs.readFile(target, "utf8");
            sendJson(res, 200, { exists: true, content, relativePath: rel });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              sendJson(res, 200, { exists: false, content: "", relativePath: rel });
            } else {
              throw error;
            }
          }
          return;
        }

        if (pathname === "/api/bridge/fs/write" && req.method === "POST") {
          const body = await readJsonBody(req);
          const rel = typeof body.relativePath === "string" ? body.relativePath : "";
          const content = typeof body.content === "string" ? body.content : "";
          if (content.length > 2_000_000) return sendJson(res, 400, { error: "文档过大" });
          const target = literatureInsideActive(rel);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, content, "utf8");
          sendJson(res, 200, { saved: true, bytes: Buffer.byteLength(content, "utf8") });
          return;
        }

        if (pathname === "/api/bridge/fs/open" && req.method === "POST") {
          const body = await readJsonBody(req);
          const rel = typeof body.relativePath === "string" ? body.relativePath : "";
          const target = literatureInsideActive(rel);
          await openPathInOs(target);
          sendJson(res, 200, { ok: true });
          return;
        }

        // 3. Independent Client Connection & Registration APIs
        if (pathname === "/api/clients" && req.method === "GET") {
          const clients = await inspectAllLiteratureClients(config.endpoint, config.token);
          sendJson(res, 200, { endpoint: config.endpoint, clients });
          return;
        }

        if (pathname === "/api/clients/probe" && req.method === "POST") {
          const probe = await probeLiteratureMcpReadiness(config.endpoint, config.token);
          sendJson(res, 200, probe);
          return;
        }

        if (pathname === "/api/clients/snippet" && req.method === "POST") {
          sendJson(res, 200, {
            endpoint: config.endpoint,
            snippet: literatureMcpSnippet(config.endpoint, config.token),
          });
          return;
        }

        const clientMatch = /^\/api\/clients\/(codex|dsh|mcode|antigravity)\/(register|unregister|inspect)$/.exec(pathname);
        if (clientMatch && req.method === "POST") {
          const [, clientName, op] = clientMatch;
          let status;
          if (clientName === "codex") {
            status = op === "register"
              ? await registerLiteratureCodex(config.endpoint, config.token)
              : op === "unregister"
                ? await unregisterLiteratureCodex(config.endpoint, config.token)
                : await inspectLiteratureCodex(config.endpoint, config.token);
          } else if (clientName === "dsh") {
            status = op === "register"
              ? await registerLiteratureDsh(config.endpoint, config.token)
              : op === "unregister"
                ? await unregisterLiteratureDsh(config.endpoint, config.token)
                : await inspectLiteratureDsh(config.endpoint, config.token);
          } else if (clientName === "antigravity") {
            status = op === "register"
              ? await registerLiteratureAntigravity(config.endpoint, config.token)
              : op === "unregister"
                ? await unregisterLiteratureAntigravity(config.endpoint, config.token)
                : await inspectLiteratureAntigravity(config.endpoint, config.token);
          } else {
            status = await inspectLiteratureMcode(config.endpoint, config.token);
          }
          sendJson(res, 200, status);
          return;
        }

        // 4. Streaming binary assets (PDFs, images) inside <activeWorkspace>/literature/
        //    (Yield to compiled Vite UI assets in dist-ui/assets/* when present)
        if (pathname.startsWith("/assets/")) {
          const uiCandidate = assertInside(uiDistDir, path.join(uiDistDir, pathname.replace(/^\/+/, "")));
          const uiFileStat = await fs.stat(uiCandidate).catch(() => undefined);
          if (uiFileStat && uiFileStat.isFile()) {
            const ext = path.extname(uiCandidate).toLowerCase();
            res.writeHead(200, { "content-type": MIME_TYPES[ext] ?? "application/octet-stream" });
            createReadStream(uiCandidate).pipe(res);
            return;
          }
          const rel = decodeURIComponent(pathname.slice("/assets/".length));
          const target = literatureInsideActive(rel);
          const stat = await fs.stat(target).catch(() => undefined);
          if (!stat || !stat.isFile()) {
            res.writeHead(404);
            res.end("Not Found");
            return;
          }
          const ext = path.extname(target).toLowerCase();
          const mime = MIME_TYPES[ext] ?? "application/octet-stream";
          res.writeHead(200, {
            "content-type": mime,
            "content-length": stat.size,
            "content-disposition": `inline; filename="${path.basename(target)}"`,
          });
          createReadStream(target).pipe(res);
          return;
        }

        // 5. Static Showcase UI (dist-ui/)
        const relUi = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        let filePath = assertInside(uiDistDir, path.join(uiDistDir, relUi));
        const stat = await fs.stat(filePath).catch(() => undefined);
        if (!stat || !stat.isFile()) {
          filePath = path.join(uiDistDir, "index.html");
        }
        const uiStat = await fs.stat(filePath).catch(() => undefined);
        if (!uiStat || !uiStat.isFile()) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end("<!doctype html><html><body style='font-family:system-ui;padding:32px'><h2>文献台独立小核服务已运行</h2><p>MCP endpoint active. Build UI with <code>npm run build:ui</code> to open the showcase.</p></body></html>");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "content-type": MIME_TYPES[ext] ?? "application/octet-stream" });
        createReadStream(filePath).pipe(res);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(res, 400, { error: message });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await mcpHandler.close();
    throw new Error("文献台独立小核未绑定 TCP 端口");
  }
  const boundPort = address.port;
  config = {
    ...config,
    port: boundPort,
    endpoint: `http://${config.host}:${boundPort}/mcp`,
  };
  const uiUrl = `http://${config.host}:${boundPort}/`;

  return {
    server,
    port: boundPort,
    endpoint: config.endpoint,
    uiUrl,
    config,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      });
      await mcpHandler.close();
    },
  };
}
