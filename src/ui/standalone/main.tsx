import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginGuidanceSnapshot, PluginHostBridge, PluginRuntimeDependencyStatus, WorkspaceScope } from "../../types/plugin-contract.js";
import type { LiteratureClientStatus } from "../../standalone/client-registration.js";
import { LiteratureWorkspace, type LiteratureNavLocation, type LiteratureNavRequest } from "../LiteratureWorkspace.js";
import { renderMarkdownHtml } from "../markdown.js";
import "./standalone.css";

interface LiteratureServerState {
  previewBase: string;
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
  const [guidanceEditing, setGuidanceEditing] = useState(false);
  const [guidanceCreating, setGuidanceCreating] = useState(false);
  const [guidanceSaving, setGuidanceSaving] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftCategoryId, setDraftCategoryId] = useState("fcat_academic_search");
  const [draftTriggers, setDraftTriggers] = useState("");
  const [draftContent, setDraftContent] = useState("");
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
    setGuidanceEditing(false);
    setGuidanceCreating(false);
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

  const stateRequest=useRef(0);
  const refreshState = useCallback(async (settings=false) => {
    const id=++stateRequest.current;
    try {
      const next = await apiJson<LiteratureServerState>(settings?"/api/state":"/api/state?view=library");
      if(id!==stateRequest.current)return;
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
      void refreshState(true);
    } else if (tab === "guidance" && !guidance) {
      apiJson<PluginGuidanceSnapshot>("/api/bridge/invoke", {
        method: "POST",
        body: JSON.stringify({ action: "guidance.getSnapshot" }),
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
      resolveWorkspaceImageUrl: relativePath => serverState.previewBase + relativePath.split("/").map(encodeURIComponent).join("/") + "?image=1",
      openWorkspaceFile: relativePath => {
        window.open(serverState.previewBase + relativePath.split("/").map(encodeURIComponent).join("/"), "_blank", "noopener,noreferrer");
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

  const clientAction = async (client: string, op: "unregister") => {
    try {
      const updated = await apiJson<LiteratureClientStatus>(`/api/clients/${client}/${op}`, { method: "POST" });
      setClients(prev => prev.map(item => (item.client === client ? updated : item)));
      showToast(updated.message, updated.ok ? "success" : "error");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const selectedGuidanceEntry = useMemo(() => {
    if (!guidance || selectedGuidanceId === "__philosophy__") return null;
    return guidance.entries.find(e => e.id === selectedGuidanceId) ?? null;
  }, [guidance, selectedGuidanceId]);

  const activeGuidanceContent = useMemo(() => {
    if (!guidance) return "";
    if (selectedGuidanceId === "__philosophy__") return guidance.philosophy;
    return selectedGuidanceEntry?.content ?? "";
  }, [guidance, selectedGuidanceId, selectedGuidanceEntry]);

  const startEditGuidance = () => {
    if (!guidance) return;
    setGuidanceCreating(false);
    if (selectedGuidanceId === "__philosophy__") {
      setDraftTitle("文献台使用哲学与工具总览");
      setDraftSummary("");
      setDraftTriggers("");
      setDraftContent(guidance.philosophy);
    } else if (selectedGuidanceEntry) {
      setDraftTitle(selectedGuidanceEntry.title);
      setDraftSummary(selectedGuidanceEntry.summary);
      setDraftCategoryId(selectedGuidanceEntry.categoryId);
      setDraftTriggers(selectedGuidanceEntry.triggers.join("，"));
      setDraftContent(selectedGuidanceEntry.content);
    }
    setGuidanceEditing(true);
  };

  const startCreateGuidance = () => {
    setGuidanceCreating(true);
    setGuidanceEditing(true);
    setDraftTitle("");
    setDraftSummary("");
    setDraftCategoryId(guidance?.categories[0]?.id ?? "fcat_academic_search");
    setDraftTriggers("");
    setDraftContent("# 自定义指导标题\n\n写下希望 AI 在文献调研或论文精读中遵守的具体要求。\n");
  };

  const saveGuidanceDraft = async () => {
    setGuidanceSaving(true);
    try {
      const triggers = draftTriggers
        .split(/[,，\n]/)
        .map(s => s.trim())
        .filter(Boolean);
      const isPhil = !guidanceCreating && selectedGuidanceId === "__philosophy__";
      const payload = isPhil
        ? { isBootstrapPhilosophy: true, content: draftContent }
        : guidanceCreating
          ? {
            categoryId: draftCategoryId,
            title: draftTitle.trim(),
            summary: draftSummary.trim() || undefined,
            triggers,
            content: draftContent,
          }
          : {
            entryId: selectedGuidanceEntry?.id,
            categoryId: selectedGuidanceEntry?.builtin ? undefined : draftCategoryId,
            title: draftTitle.trim(),
            summary: draftSummary.trim(),
            triggers,
            content: draftContent,
          };
      const updated = await apiJson<PluginGuidanceSnapshot>("/api/bridge/invoke", {
        method: "POST",
        body: JSON.stringify({ action: "guidance.saveEntry", payload }),
      });
      setGuidance(updated);
      if (guidanceCreating) {
        const newest = updated.entries[updated.entries.length - 1];
        if (newest) setSelectedGuidanceId(newest.id);
      }
      setGuidanceEditing(false);
      setGuidanceCreating(false);
      showToast("已保存文献台指导定制", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setGuidanceSaving(false);
    }
  };

  const toggleGuidanceEntryStatus = async () => {
    if (!selectedGuidanceEntry) return;
    setGuidanceSaving(true);
    try {
      const nextStatus = selectedGuidanceEntry.status === "disabled" ? "active" : "disabled";
      const updated = await apiJson<PluginGuidanceSnapshot>("/api/bridge/invoke", {
        method: "POST",
        body: JSON.stringify({
          action: "guidance.saveEntry",
          payload: { entryId: selectedGuidanceEntry.id, status: nextStatus },
        }),
      });
      setGuidance(updated);
      showToast(nextStatus === "disabled" ? "已停用该条目（AI 将不再读取）" : "已重新启用该条目", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换状态失败", "error");
    } finally {
      setGuidanceSaving(false);
    }
  };

  const resetCurrentGuidance = async () => {
    setGuidanceSaving(true);
    try {
      const isPhil = selectedGuidanceId === "__philosophy__";
      const payload = isPhil
        ? { isBootstrapPhilosophy: true }
        : { entryId: selectedGuidanceEntry?.id };
      const updated = await apiJson<PluginGuidanceSnapshot>("/api/bridge/invoke", {
        method: "POST",
        body: JSON.stringify({ action: "guidance.resetEntry", payload }),
      });
      setGuidance(updated);
      if (!isPhil && selectedGuidanceEntry && selectedGuidanceEntry.builtin === false) {
        setSelectedGuidanceId("__philosophy__");
      }
      setGuidanceEditing(false);
      setGuidanceCreating(false);
      showToast(
        !isPhil && selectedGuidanceEntry?.builtin === false ? "已删除自定义条目" : "已恢复出厂默认",
        "success",
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "重置失败", "error");
    } finally {
      setGuidanceSaving(false);
    }
  };

  return (
    <div className="literature-shell">
      <aside className="literature-sidebar">
        <div className="literature-ws-switcher">
          <button type="button" className="literature-ws-btn" aria-expanded={wsPopoverOpen} onClick={() => setWsPopoverOpen(v => !v)}>
            <div style={{ display: "flex", alignItems: "center", gap: 9, minWidth: 0 }}>
              <span className="literature-ws-mark">文</span>
              <div style={{ minWidth: 0 }}>
                <div className="literature-ws-name">{serverState?.scope.displayName || "文献台"}</div>
                <div className="literature-ws-sub">{serverState?.scope.workspaceRoot || "连接中…"}</div>
              </div>
            </div>
            <span className="db-chevron" aria-hidden="true" />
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
              <span>{serverState?"文献台已连接":"连接中…"}</span>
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
            key={bridge.scope.scopeId}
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
                <span style={{ fontSize: 12, fontWeight: 600 }}>文献台指导与 Playbook</span>
                <button type="button" className="db-btn sm" onClick={startCreateGuidance}>+ 新建</button>
              </div>
              <div className="literature-list-scroll">
                <button
                  type="button"
                  className={`literature-list-item ${!guidanceCreating && selectedGuidanceId === "__philosophy__" ? "active" : ""}`}
                  onClick={() => navigateGuidance("__philosophy__")}
                >
                  <div className="literature-list-item-title">文献台使用哲学与工具总览</div>
                  <div className="literature-list-item-meta">
                    <span>bootstrap 入口</span>
                    {guidance?.philosophyOverridden && <span className="db-pill amber">已定制</span>}
                  </div>
                </button>
                {(guidance?.categories ?? []).map(cat => {
                  const catEntries = (guidance?.entries ?? []).filter(e => e.categoryId === cat.id);
                  return (
                    <div key={cat.id} className="literature-guidance-group">
                      <div className="literature-guidance-group-title">{cat.title}</div>
                      {catEntries.map(entry => (
                        <button
                          key={entry.id}
                          type="button"
                          className={`literature-list-item ${!guidanceCreating && selectedGuidanceId === entry.id ? "active" : ""}`}
                          style={entry.status === "disabled" ? { opacity: 0.55 } : undefined}
                          onClick={() => navigateGuidance(entry.id)}
                        >
                          <div className="literature-list-item-title">{entry.title}</div>
                          <div className="literature-list-item-meta">
                            <span>{entry.id}</span>
                            {entry.builtin === false && <span className="db-pill green">自定义</span>}
                            {entry.overridden && <span className="db-pill amber">已定制</span>}
                            {entry.status === "disabled" && <span className="db-pill">已停用</span>}
                          </div>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </aside>
            <section className="literature-reader-pane">
              <div className="literature-guidance-toolbar">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 650 }}>
                    {guidanceCreating
                      ? "新建自定义文献台指导"
                      : selectedGuidanceId === "__philosophy__"
                        ? "文献台使用哲学与工具总览"
                        : selectedGuidanceEntry?.title ?? ""}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6, flex: "none" }}>
                  {!guidanceEditing ? (
                    <>
                      <button type="button" className="db-btn sm primary" onClick={startEditGuidance}>编辑</button>
                      {selectedGuidanceEntry && (
                        <button
                          type="button"
                          className="db-btn sm"
                          disabled={guidanceSaving}
                          onClick={() => void toggleGuidanceEntryStatus()}
                        >
                          {selectedGuidanceEntry.status === "disabled" ? "启用" : "停用"}
                        </button>
                      )}
                      {((selectedGuidanceId === "__philosophy__" && guidance?.philosophyOverridden) ||
                        selectedGuidanceEntry?.overridden ||
                        selectedGuidanceEntry?.builtin === false) && (
                        <button
                          type="button"
                          className="db-btn sm"
                          disabled={guidanceSaving}
                          onClick={() => void resetCurrentGuidance()}
                        >
                          {selectedGuidanceEntry?.builtin === false ? "删除" : "恢复默认"}
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="db-btn sm primary"
                        disabled={guidanceSaving}
                        onClick={() => void saveGuidanceDraft()}
                      >
                        {guidanceSaving ? "保存中…" : "保存"}
                      </button>
                      <button
                        type="button"
                        className="db-btn sm"
                        disabled={guidanceSaving}
                        onClick={() => { setGuidanceEditing(false); setGuidanceCreating(false); }}
                      >
                        取消
                      </button>
                    </>
                  )}
                </div>
              </div>
              {guidanceEditing ? (
                <div className="literature-guidance-editor">
                  {(guidanceCreating || selectedGuidanceId !== "__philosophy__") && (
                    <div className="literature-guidance-fields">
                      <input
                        className="db-input"
                        value={draftTitle}
                        onChange={e => setDraftTitle(e.target.value)}
                        placeholder="标题"
                      />
                      {(guidanceCreating || selectedGuidanceEntry?.builtin === false) && (
                        <select
                          className="db-input"
                          value={draftCategoryId}
                          onChange={e => setDraftCategoryId(e.target.value)}
                        >
                          {(guidance?.categories ?? []).map(cat => (
                            <option key={cat.id} value={cat.id}>{cat.title}</option>
                          ))}
                        </select>
                      )}
                      <input
                        className="db-input"
                        value={draftSummary}
                        onChange={e => setDraftSummary(e.target.value)}
                        placeholder="一句话摘要（用于 AI 目录检索筛选）"
                      />
                      <input
                        className="db-input"
                        value={draftTriggers}
                        onChange={e => setDraftTriggers(e.target.value)}
                        placeholder="触发词（逗号分隔）"
                      />
                    </div>
                  )}
                  <textarea
                    className="literature-guidance-textarea"
                    value={draftContent}
                    onChange={e => setDraftContent(e.target.value)}
                    spellCheck={false}
                  />
                </div>
              ) : (
                <div className="literature-doc-scroll">
                  <article
                    className="db-prose"
                    dangerouslySetInnerHTML={{ __html: renderMarkdownHtml(activeGuidanceContent) }}
                  />
                </div>
              )}
            </section>
          </div>
        )}

        {tab === "settings" && serverState && (
          <div className="literature-page-scroll">
            <div className="literature-section-head">
              <div>
                <h1>连接与设置</h1>
                <p>使用本地 CLI 运行文献命令，管理工作目录与外观。</p>
              </div>
            </div>

            <div className="literature-settings-grid">
              <section className="literature-panel">
                <h3>本地命令</h3><p><code>dashbear-literature --help</code></p><p>查看当前工作目录与引导是否可用</p><code>dashbear-literature doctor --json</code><p>{serverState.configPath}</p>
              </section>

              <section className="literature-panel">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 }}>
                  <h3>旧版连接清理</h3>
                  <button type="button" className="db-btn sm" disabled={clientsLoading} onClick={() => void refreshClients()}>
                    {clientsLoading ? "检查中…" : "重新检查"}
                  </button>
                </div>
                <p className="literature-panel-desc">旧版文献 MCP 已由 CLI 替代。可在这里移除旧连接。</p>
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
                      {item.writable&&<button type="button" className="db-btn sm" onClick={()=>void clientAction(item.client,"unregister")}>移除旧连接</button>}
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

