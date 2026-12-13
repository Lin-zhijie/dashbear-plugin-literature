import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginGuidanceSnapshot, PluginHostBridge, PluginRuntimeDependencyStatus, WorkspaceScope } from "../../types/plugin-contract.js";
import type { LiteratureClientStatus } from "../../standalone/client-registration.js";
import { LiteratureWorkspace, type LiteratureNavLocation, type LiteratureNavRequest } from "../LiteratureWorkspace.js";
import { renderMarkdownHtml } from "../markdown.js";
import "./standalone.css";

interface LiteratureServerState {
  name: string;
  version: string;
  endpoint: string;
  uiUrl: string;
  configPath: string;
  scope: WorkspaceScope;
  workspaces: WorkspaceScope[];
  tools: string[];
  runtime: PluginRuntimeDependencyStatus[];
  traces: Array<{ traceId: string; tool: string; ok: boolean; durationMs: number; startedAt: string }>;
}

type StandaloneTab = "workspace" | "guidance" | "settings";
type ThemeChoice = "system" | "light" | "dark";
type AccentChoice = "graphite" | "indigo" | "emerald";

interface StandaloneNavState {
  tab: StandaloneTab;
  guidanceId: string;
  literature: LiteratureNavLocation;
}

const DEFAULT_LITERATURE_NAV: LiteratureNavLocation = {
  view: "catalog",
  selectedKey: null,
  selectedBriefingSlug: null,
};

function standaloneNavEqual(a: StandaloneNavState, b: StandaloneNavState): boolean {
  if (a.tab !== b.tab) return false;
  if (a.tab === "guidance") return a.guidanceId === b.guidanceId;
  if (a.tab === "workspace") {
    return (
      a.literature.view === b.literature.view &&
      a.literature.selectedKey === b.literature.selectedKey &&
      a.literature.selectedBriefingSlug === b.literature.selectedBriefingSlug
    );
  }
  return true;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

const CLIENT_LABELS: Record<string, string> = {
  codex: "Codex",
  dsh: "DeepSeek Harness",
  mcode: "MiniMax Code",
  antigravity: "Antigravity",
};

export const LiteratureStandaloneApp: React.FC = () => {
  const [serverState, setServerState] = useState<LiteratureServerState | null>(null);
  const [tab, setTab] = useState<StandaloneTab>("workspace");
  const [wsPopoverOpen, setWsPopoverOpen] = useState(false);
  const [newWsPath, setNewWsPath] = useState("");
  const [clients, setClients] = useState<LiteratureClientStatus[]>([]);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [guidance, setGuidance] = useState<PluginGuidanceSnapshot | null>(null);
  const [selectedGuidanceId, setSelectedGuidanceId] = useState<string>("__philosophy__");
  const [toast, setToast] = useState<{ message: string; level: "info" | "success" | "error" } | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>(() => (localStorage.getItem("literature:theme") as ThemeChoice) || "system");
  const [accent, setAccent] = useState<AccentChoice>(() => (localStorage.getItem("literature:accent") as AccentChoice) || "graphite");

  // Native browser History API sync so mouse side buttons & browser Back/Forward work seamlessly
  const navRef = useRef<StandaloneNavState>({
    tab: "workspace",
    guidanceId: "__philosophy__",
    literature: DEFAULT_LITERATURE_NAV,
  });
  const navSeqRef = useRef(0);
  const [literatureNavRequest, setLiteratureNavRequest] = useState<LiteratureNavRequest | null>(null);

  const commitBrowserNav = useCallback((next: StandaloneNavState, mode: "push" | "replace" = "push") => {
    if (standaloneNavEqual(navRef.current, next)) return;
    navRef.current = next;
    try {
      if (mode === "replace") {
        window.history.replaceState({ literatureNav: next }, "");
      } else {
        window.history.pushState({ literatureNav: next }, "");
      }
    } catch {
      // ignore restricted history environments
    }
  }, []);

  useEffect(() => {
    try {
      window.history.replaceState({ literatureNav: navRef.current }, "");
    } catch {
      // ignore
    }
    const onPopState = (event: PopStateEvent) => {
      const saved = (event.state as { literatureNav?: StandaloneNavState } | null)?.literatureNav;
      if (!saved) return;
      navRef.current = saved;
      setTab(saved.tab);
      setSelectedGuidanceId(saved.guidanceId);
      const seq = ++navSeqRef.current;
      setLiteratureNavRequest({
        seq,
        view: saved.literature.view,
        selectedKey: saved.literature.selectedKey,
        selectedBriefingSlug: saved.literature.selectedBriefingSlug,
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateTab = useCallback((nextTab: StandaloneTab) => {
    setTab(nextTab);
    commitBrowserNav({ ...navRef.current, tab: nextTab }, "push");
  }, [commitBrowserNav]);

  const navigateGuidance = useCallback((nextId: string) => {
    setSelectedGuidanceId(nextId);
    commitBrowserNav({ ...navRef.current, tab: "guidance", guidanceId: nextId }, "push");
  }, [commitBrowserNav]);

  const handleLiteratureNavigate = useCallback((loc: LiteratureNavLocation, mode: "push" | "replace") => {
    commitBrowserNav({ ...navRef.current, tab: "workspace", literature: loc }, mode);
  }, [commitBrowserNav]);

  const showToast = useCallback((message: string, level: "info" | "success" | "error" = "info") => {
    setToast({ message, level });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    localStorage.setItem("literature:theme", theme);
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("literature:accent", accent);
    if (accent === "graphite") delete document.documentElement.dataset.accent;
    else document.documentElement.dataset.accent = accent;
  }, [accent]);

  const refreshState = useCallback(async () => {
    try {
      const next = await apiJson<LiteratureServerState>("/api/state");
      setServerState(next);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "连接文献台服务失败", "error");
    }
  }, [showToast]);

  const refreshClients = useCallback(async () => {
    setClientsLoading(true);
    try {
      const res = await apiJson<{ clients: LiteratureClientStatus[] }>("/api/clients");
      setClients(res.clients);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "检查客户端状态失败", "error");
    } finally {
      setClientsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  useEffect(() => {
    if (tab === "settings") {
      void refreshClients();
      void refreshState();
    } else if (tab === "guidance" && !guidance) {
      apiJson<PluginGuidanceSnapshot>("/api/bridge/invoke", {
        method: "POST",
        body: JSON.stringify({ action: "guidance.snapshot" }),
      }).then(setGuidance).catch(() => undefined);
    }
  }, [tab, guidance, refreshClients, refreshState]);

  const bridge: PluginHostBridge | null = useMemo(() => {
    if (!serverState) return null;
    return {
      mode: "standalone",
      scope: serverState.scope,
      invoke: <T = unknown>(action: string, payload?: unknown) =>
        apiJson<T>("/api/bridge/invoke", {
          method: "POST",
          body: JSON.stringify({ action, payload }),
        }),
      fs: {
        readText: (relativePath: string) =>
          apiJson<{ exists: boolean; content: string; relativePath: string }>("/api/bridge/fs/read", {
            method: "POST",
            body: JSON.stringify({ relativePath }),
          }),
        writeText: (relativePath: string, content: string) =>
          apiJson<{ saved: boolean; bytes: number }>("/api/bridge/fs/write", {
            method: "POST",
            body: JSON.stringify({ relativePath, content }),
          }),
        openInOs: async (relativePath: string) => {
          await apiJson("/api/bridge/fs/open", {
            method: "POST",
            body: JSON.stringify({ relativePath }),
          });
        },
      },
      resolveAssetUrl: (relativePath: string) => {
        const clean = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
        return `/assets/${clean.split("/").map(encodeURIComponent).join("/")}`;
      },
      openExternalUrl: async (url: string) => {
        window.open(url, "_blank", "noopener,noreferrer");
      },
      ui: {
        toast: showToast,
      },
    };
  }, [serverState, showToast]);

  const switchWorkspace = async (workspaceRoot: string) => {
    try {
      await apiJson("/api/workspaces/active", {
        method: "POST",
        body: JSON.stringify({ workspaceRoot }),
      });
      setWsPopoverOpen(false);
      await refreshState();
      showToast(`已切换工作目录：${workspaceRoot}`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换失败", "error");
    }
  };

  const addWorkspace = async () => {
    if (!newWsPath.trim()) return;
    try {
      await apiJson("/api/workspaces/add", {
        method: "POST",
        body: JSON.stringify({ workspaceRoot: newWsPath.trim(), activate: true }),
      });
      setNewWsPath("");
      await refreshState();
      showToast("已添加并切换到新工作目录", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "添加目录失败", "error");
    }
  };

  const clientAction = async (client: string, op: "register" | "unregister") => {
    try {
      const updated = await apiJson<LiteratureClientStatus>(`/api/clients/${client}/${op}`, { method: "POST" });
      setClients(prev => prev.map(item => (item.client === client ? updated : item)));
      showToast(updated.message, updated.ok || op === "unregister" ? "success" : "error");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const copySnippet = async () => {
    try {
      const res = await apiJson<{ snippet: string }>("/api/clients/snippet", { method: "POST" });
      await navigator.clipboard.writeText(res.snippet);
      showToast("已复制文献台 MCP JSON 接入片段到剪贴板", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "复制失败", "error");
    }
  };

  const runProbe = async () => {
    try {
      const res = await apiJson<{ ready: boolean; message: string }>("/api/clients/probe", { method: "POST" });
      showToast(res.message, res.ready ? "success" : "error");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "探测失败", "error");
    }
  };

  const activeGuidanceContent = useMemo(() => {
    if (!guidance) return "";
    if (selectedGuidanceId === "__philosophy__") return guidance.philosophy;
    return guidance.entries.find(e => e.id === selectedGuidanceId)?.content ?? "";
  }, [guidance, selectedGuidanceId]);

  return (
    <div className="literature-shell">
      <aside className="literature-sidebar">
        <div className="literature-ws-switcher">
          <button type="button" className="literature-ws-btn" onClick={() => setWsPopoverOpen(v => !v)}>
            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
              <span className="literature-ws-mark">文</span>
              <div style={{ minWidth: 0 }}>
                <div className="literature-ws-name">{serverState?.scope.displayName || "文献台"}</div>
                <div className="literature-ws-sub">{serverState?.scope.workspaceRoot || "连接中…"}</div>
              </div>
            </div>
            <span style={{ color: "var(--muted)", fontSize: 11 }}>▾</span>
          </button>

          {wsPopoverOpen && serverState && (
            <div className="db-card" style={{ marginTop: 6, padding: 6, boxShadow: "var(--shadow)" }}>
              {serverState.workspaces.map(ws => (
                <button
                  key={ws.workspaceRoot}
                  type="button"
                  className={`literature-nav-item ${ws.workspaceRoot === serverState.scope.workspaceRoot ? "active" : ""}`}
                  style={{ height: "auto", padding: "6px 8px", flexDirection: "column", alignItems: "flex-start", gap: 2 }}
                  onClick={() => void switchWorkspace(ws.workspaceRoot)}
                >
                  <span style={{ fontSize: 12.5 }}>{ws.displayName}</span>
                  <span style={{ fontSize: 10.5, color: "var(--muted)", wordBreak: "break-all" }}>{ws.workspaceRoot}</span>
                </button>
              ))}
              <div style={{ display: "flex", gap: 4, marginTop: 6, paddingTop: 6, borderTop: "1px solid var(--line-2)" }}>
                <input
                  className="db-input"
                  style={{ flex: 1, minWidth: 0 }}
                  value={newWsPath}
                  onChange={e => setNewWsPath(e.target.value)}
                  placeholder="输入本地目录路径…"
                  onKeyDown={e => { if (e.key === "Enter") void addWorkspace(); }}
                />
                <button type="button" className="db-btn sm primary" onClick={() => void addWorkspace()}>添加</button>
              </div>
            </div>
          )}
        </div>

        <nav className="literature-nav">
          <button
            type="button"
            className={`literature-nav-item ${tab === "workspace" ? "active" : ""}`}
            onClick={() => navigateTab("workspace")}
          >
            <span>▣</span><span>文献台</span>
          </button>
          <button
            type="button"
            className={`literature-nav-item ${tab === "guidance" ? "active" : ""}`}
            onClick={() => navigateTab("guidance")}
          >
            <span>✦</span><span>调研方法</span>
          </button>
          <button
            type="button"
            className={`literature-nav-item ${tab === "settings" ? "active" : ""}`}
            onClick={() => navigateTab("settings")}
          >
            <span>⚙</span><span>连接与设置</span>
          </button>
        </nav>

        <div className="literature-side-foot">
          <div className="literature-status-row">
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className={`db-dot ${serverState ? "ok" : "warn"}`} />
              <span>{serverState ? "文献台 MCP 运行中" : "连接中…"}</span>
            </span>
            <span style={{ fontSize: 11 }}>v{serverState?.version ?? "0.2"}</span>
          </div>
          <div className="db-seg" style={{ width: "100%", justifyContent: "space-between" }}>
            {(["system", "light", "dark"] as ThemeChoice[]).map(t => (
              <button
                key={t}
                type="button"
                className={`db-seg-btn ${theme === t ? "active" : ""}`}
                style={{ flex: 1 }}
                onClick={() => setTheme(t)}
              >
                {t === "system" ? "跟随" : t === "light" ? "浅色" : "深色"}
              </button>
            ))}
          </div>
        </div>
      </aside>

      <main className="literature-main">
        {tab === "workspace" && bridge && (
          <LiteratureWorkspace
            bridge={bridge}
            initialState={navRef.current.literature}
            navigationRequest={literatureNavRequest}
            onNavigate={handleLiteratureNavigate}
            title="DashBear 文献台插件"
          />
        )}

        {tab === "guidance" && (
          <div className="literature-guidance-layout">
            <aside className="literature-list-pane">
              <div className="literature-list-head">
                <span style={{ fontSize: 12, fontWeight: 600 }}>文献台内置调研方法</span>
                <span style={{ fontSize: 11, color: "var(--muted)" }}>只读</span>
              </div>
              <div className="literature-list-scroll">
                <button
                  type="button"
                  className={`literature-list-item ${selectedGuidanceId === "__philosophy__" ? "active" : ""}`}
                  onClick={() => navigateGuidance("__philosophy__")}
                >
                  <div className="literature-list-item-title">文献台使用哲学与工具总览</div>
                  <div className="literature-list-item-meta"><span>bootstrap 入口</span></div>
                </button>
                {(guidance?.entries ?? []).map(entry => (
                  <button
                    key={entry.id}
                    type="button"
                    className={`literature-list-item ${selectedGuidanceId === entry.id ? "active" : ""}`}
                    onClick={() => navigateGuidance(entry.id)}
                  >
                    <div className="literature-list-item-title">{entry.title}</div>
                    <div className="literature-list-item-meta"><span>{entry.id}</span></div>
                  </button>
                ))}
              </div>
            </aside>
            <section className="literature-reader-pane">
              <div className="literature-doc-scroll">
                <article
                  className="db-prose"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownHtml(activeGuidanceContent) }}
                />
              </div>
            </section>
          </div>
        )}

        {tab === "settings" && serverState && (
          <div className="literature-page-scroll">
            <div className="literature-section-head">
              <div>
                <h1>连接与设置</h1>
                <p>将文献台作为独立 MCP 小核接入任意 AI 客户端，管理授权工作目录与外观。</p>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="db-btn" onClick={() => void runProbe()}>探测协议连通</button>
                <button type="button" className="db-btn primary" onClick={() => void copySnippet()}>复制通用 MCP 片段</button>
              </div>
            </div>

            <div className="literature-settings-grid">
              <section className="literature-panel">
                <h3>独立 MCP 端点</h3>
                <p className="literature-panel-desc">文献台独立提供 Streamable HTTP MCP，包含 {serverState.tools.length} 个文献与调研工具。</p>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                  <code className="db-pill">{serverState.endpoint}</code>
                  <span style={{ fontSize: 12, color: "var(--muted)" }}>配置文件：{serverState.configPath}</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 10 }}>
                  {serverState.tools.map(t => <code key={t} className="db-pill">{t}</code>)}
                </div>
              </section>

              <section className="literature-panel">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                  <h3>AI 客户端独立接入</h3>
                  <button type="button" className="db-btn sm" disabled={clientsLoading} onClick={() => void refreshClients()}>
                    {clientsLoading ? "检查中…" : "重新检查"}
                  </button>
                </div>
                <p className="literature-panel-desc">使用独立服务名 <code>dashbear-plugin-literature</code> 与独立环境变量 <code>DASHBEAR_LITERATURE_KERNEL_TOKEN</code>，不影响其他 MCP 服务。</p>
                {clients.map(item => (
                  <div key={item.client} className="literature-client-row">
                    <div>
                      <div className="literature-client-title">
                        <span className={`db-dot ${item.ok ? "ok" : item.registered ? "warn" : ""}`} />
                        <span>{CLIENT_LABELS[item.client] ?? item.client}</span>
                        <span className={`db-pill ${item.ok ? "green" : item.registered ? "amber" : ""}`}>
                          {item.ok ? "已接入·可连通" : item.registered ? "已登记·待核验" : "未接入"}
                        </span>
                      </div>
                      <p className="literature-client-msg">{item.message}</p>
                    </div>
                    <div style={{ display: "flex", gap: 6, flex: "none" }}>
                      {item.writable ? (
                        <>
                          <button type="button" className="db-btn sm primary" onClick={() => void clientAction(item.client, "register")}>接入</button>
                          <button type="button" className="db-btn sm" onClick={() => void clientAction(item.client, "unregister")}>移除</button>
                        </>
                      ) : (
                        <button type="button" className="db-btn sm primary" onClick={() => void copySnippet()}>复制片段</button>
                      )}
                    </div>
                  </div>
                ))}
              </section>

              <section className="literature-panel">
                <h3>外观与点缀色</h3>
                <p className="literature-panel-desc">沿用 Magpie / Alma 极静中性表面，支持浅色、深色与跟随系统。</p>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                  <div className="db-seg">
                    {(["graphite", "indigo", "emerald"] as AccentChoice[]).map(a => (
                      <button
                        key={a}
                        type="button"
                        className={`db-seg-btn ${accent === a ? "active" : ""}`}
                        onClick={() => setAccent(a)}
                      >
                        {a === "graphite" ? "Alma 石墨" : a === "indigo" ? "Magpie 靛蓝" : "翡翠"}
                      </button>
                    ))}
                  </div>
                </div>
              </section>

              <section className="literature-panel">
                <h3>外部运行时依赖自检</h3>
                <p className="literature-panel-desc">缺失可选依赖不阻塞文献台启动，仅影响动态页面无头浏览器下载。</p>
                {serverState.runtime.map(dep => (
                  <div key={dep.id} className="literature-client-row">
                    <div>
                      <div className="literature-client-title">
                        <span className={`db-dot ${dep.available ? "ok" : "warn"}`} />
                        <span>{dep.label}</span>
                      </div>
                      <p className="literature-client-msg">{dep.detail}</p>
                    </div>
                    <span className={`db-pill ${dep.available ? "green" : ""}`}>{dep.available ? "可用" : "未安装（可选）"}</span>
                  </div>
                ))}
              </section>
            </div>
          </div>
        )}
      </main>

      {toast && <div className={`db-toast ${toast.level}`}>{toast.message}</div>}
    </div>
  );
};

