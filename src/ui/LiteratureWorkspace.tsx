import { SideRailHandle, useSideRailWidth } from "@dashbear/ui-tokens/side-rail";
import { useReaderList } from "./ReaderList.js";
import { useExternalPdf, useSelectedText } from "./selected-material.js";
import { materialIssues } from "../core/attention.js";
import { GroupSidebar, ExportControls } from "./CatalogTools.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PluginHostBridge } from "../types/plugin-contract.js";
import type { LiteratureBriefingEntry, LiteratureBriefingsScan } from "../core/literature-briefings.js";
import type { LiteratureCorpusEntry, LiteratureCorpusScan } from "../domain/literature-corpus.js";
import { clickedMarkdownHref, DocumentModes, MarkdownEditor, MarkdownReader, PdfReader, resolveDocumentPath } from "@dashbear/document-kit";
import { documentPath, literatureImages } from "./documents.js";
import { isConfirmEnter, isImeComposing } from "./ime.js";
import "./literature.css";
import { LibraryPanel } from "./LibraryPanel.js";
import type { BrowserCatalog as Catalog } from "../library/background.js";
import { downloadProgress, isPendingDownload } from "../library/downloads.js";
import {
  classifyLiteratureOpenObjectRequest,
  pageContextSignature,
  resolveLiteratureOpenObject,
  selectLiteraturePageContext,
  readingLocation,
  type LiteratureBriefingPageView,
  literatureObjectLink,
  targetContextKey,
  type LiteratureOpenResult,
  type LiteratureOpenObjectRequest,
  type LiteratureOpenObjectTarget,
  type LiteraturePageContext,
  type LiteraturePaperPageView,
} from "./page-context.js";

function nearestVisibleHeading(scroller: HTMLElement): string | null {
  const headings = scroller.querySelectorAll<HTMLElement>(
    "[data-document-path] h1, [data-document-path] h2, [data-document-path] h3, [data-document-path] h4, [data-document-path] h5, [data-document-path] h6",
  );
  if (headings.length === 0) return null;
  const bounds = scroller.getBoundingClientRect();
  if (bounds.height <= 0) return null;
  const threshold = bounds.top + Math.min(140, Math.max(48, bounds.height * 0.25));
  let current: HTMLElement | null = null;
  for (const heading of headings) {
    const rect = heading.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (rect.top <= threshold) current = heading;
    else break;
  }
  if (!current) {
    const first = headings[0];
    if (first) {
      const rect = first.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) current = first;
    }
  }
  return current ? String(Array.prototype.indexOf.call(headings, current) + 1) : null;
}

/** 只在详情页明确保存，不根据文件状态或打开标签自动分诊。 */
function ReadingChoice({ paper, bridge, refresh }: {
  paper: LiteratureCorpusEntry;
  bridge: PluginHostBridge;
  refresh: () => Promise<void>;
}) {
  const [depth, setDepth] = useState<string>(paper.reading?.depth ?? "");
  const [note, setNote] = useState(paper.reading?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!paper.files.record) return <small>请先建档，再记录阅读分诊。</small>;
  async function save() {
    setSaving(true);
    setError("");
    try {
      await bridge.invoke("library.triage", {
        scopeId: bridge.scope.scopeId, key: paper.key, depth,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }
  return <div className="literature-reading-choice">
    <select aria-label="阅读分诊" value={depth} disabled={saving} onChange={e => setDepth(e.target.value)}>
      <option value="" disabled>待分诊</option>
      <option value="core">核心精读</option>
      <option value="skim">背景速览</option>
      <option value="excluded">偏题排除</option>
    </select>
    <input aria-label="分诊说明" value={note} disabled={saving} placeholder="一句话定位或理由"
      onChange={e => setNote(e.target.value)}
      onKeyDown={e => {
        // 回车即保存；输入法组字时的回车只确认候选字。
        if (!isConfirmEnter(e)) return;
        e.preventDefault();
        if (!saving && depth && !(depth === paper.reading?.depth && note.trim() === (paper.reading.note ?? ""))) void save();
      }} />
    <button type="button" className="db-btn sm" disabled={saving || !depth ||
      (depth === paper.reading?.depth && note.trim() === (paper.reading.note ?? ""))}
      onClick={() => void save()}>{saving ? "保存中…" : "保存分诊"}</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}

export type LiteratureViewTab = "catalog" | "browse" | "briefings";
export type LiteratureGroupBy = "category" | "group" | "year" | "round";
export type LiteratureDocTab = "pdf" | "ai" | "human" | "record";
type ReportIndex = LiteratureBriefingsScan | { count: number };

export interface LiteratureViewState {
  view: LiteratureViewTab;
  search: string;
  groupFilter: string;
  categoryFilter: string;
  roundFilter: string;
  artifactFilter: string;
  sortBy: string;
  groupBy: LiteratureGroupBy;
  selectedKey: string | null;
  docTab: LiteratureDocTab;
  splitPdf: boolean;
  sidebarCollapsed: boolean;
  selectedBriefingSlug: string | null;
  drafts: Record<string, string>;
}

export const DEFAULT_LITERATURE_STATE: LiteratureViewState = {
  view: "catalog",
  search: "",
  groupFilter: "",
  categoryFilter: "",
  roundFilter: "",
  artifactFilter: "",
  sortBy: "category",
  groupBy: "category",
  selectedKey: null,
  docTab: "ai",
  splitPdf: false,
  sidebarCollapsed: false,
  selectedBriefingSlug: null,
  drafts: {},
};

const CATEGORY_ORDER = [
  "foundational",
  "survey",
  "mainstream",
  "frontier",
  "baseline",
  "counter",
  "background",
] as const;

const CATEGORY_LABELS: Record<string, string> = {
  foundational: "奠基",
  survey: "综述",
  mainstream: "主流",
  frontier: "前沿",
  baseline: "基线",
  counter: "反证",
  background: "背景",
};

const CATEGORY_TONE: Record<string, string> = {
  foundational: "purple",
  survey: "blue",
  mainstream: "",
  frontier: "green",
  baseline: "amber",
  counter: "red",
  background: "",
};

const VIA_LABELS: Record<string, string> = {
  keyword_search: "关键词检索",
  citation_backward: "后向引文",
  citation_forward: "前向施引",
  co_citation: "共引扩展",
  reading_extraction: "精读提取",
  manual: "人工补充",
};

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function externalPaperUrl(entry: LiteratureCorpusEntry): string | null {
  if (entry.keyInfo.url && /^https?:\/\//i.test(entry.keyInfo.url)) return entry.keyInfo.url;
  if (entry.keyInfo.doi) return `https://doi.org/${encodeURIComponent(entry.keyInfo.doi)}`;
  if (entry.keyInfo.arxivId) return `https://arxiv.org/abs/${encodeURIComponent(entry.keyInfo.arxivId)}`;
  if (entry.keyInfo.pmid) return `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(entry.keyInfo.pmid)}/`;
  return null;
}

function pendingLabel(entry: LiteratureCorpusEntry) {
  if (entry.facts.reviewCandidate) return "候选 PDF 待核对";
  switch (entry.facts.downloadStatus) {
    case "verification_required": return "需要验证";
    case "failed": return "下载失败";
    case "downloaded": return "正文缺失";
    default: return "待下载";
  }
}

type MoreItem = { label: string; onSelect: () => void; disabled?: boolean };

/** 嵌入态把低频操作收进「更多」菜单，独立态仍直接平铺按钮。 */
function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    // 打开后焦点进入第一项；关闭时回到触发按钮，键盘用户不会丢焦点。
    menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      event.preventDefault();
      close(true);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if (event.key === "Tab") {
      event.preventDefault();
      close(true);
      return;
    }
    const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? buttons[(index + 1) % buttons.length]
      : event.key === "ArrowUp" ? buttons[(index - 1 + buttons.length) % buttons.length]
      : event.key === "Home" ? buttons[0]
      : event.key === "End" ? buttons[buttons.length - 1]
      : null;
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return (
    <div className="lit-more" ref={box}>
      <button
        type="button"
        className="db-icon-btn"
        ref={trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="更多操作"
        title="更多操作"
        onClick={() => setOpen(value => !value)}
      >
        <span aria-hidden>⋯</span>
      </button>
      {open && (
        <div className="lit-more-menu" role="menu" aria-label="更多操作" ref={menu} onKeyDown={onMenuKeyDown}>
          {items.map(item => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className="lit-more-item"
              disabled={item.disabled}
              onClick={() => {
                close(true);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 自绘弹层的键盘与焦点约定：打开时把焦点移进弹层，Esc 关闭（输入法组字时不误关），
 * 关闭后焦点回到触发控件。背景内容由调用方置为 inert，Tab 不会穿透。
 */
function useDialog(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>("input, select, textarea, button.primary") ?? ref.current;
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event)) return;
      event.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      opener?.focus?.();
    };
  }, [open]);
  return ref;
}

export interface LiteratureNavLocation {
  view: LiteratureViewTab;
  selectedKey: string | null;
  selectedBriefingSlug: string | null;
}

export interface LiteratureNavRequest {
  seq: number;
  view?: LiteratureViewTab;
  selectedKey?: string | null;
  selectedBriefingSlug?: string | null;
}

export interface LiteratureWorkspaceProps {
  bridge: PluginHostBridge;
  initialState?: Partial<LiteratureViewState>;
  onStateChange?: (state: LiteratureViewState) => void;
  onPageContextChange?: (context: LiteraturePageContext | null) => void;
  openObjectRequest?: LiteratureOpenObjectRequest | null;
  onOpenResult?: (result: LiteratureOpenResult) => void;
  navigationRequest?: LiteratureNavRequest | null;
  onNavigate?: (location: LiteratureNavLocation, mode: "push" | "replace") => void;
  refreshToken?: number;
  title?: string;
}

export const LiteratureWorkspace: React.FC<LiteratureWorkspaceProps> = ({
  bridge,
  initialState,
  onStateChange,
  onPageContextChange,
  openObjectRequest,
  onOpenResult,
  navigationRequest,
  onNavigate,
  refreshToken = 0,
  title,
}) => {
  const [viewState, setViewState] = useState<LiteratureViewState>(() => ({
    ...DEFAULT_LITERATURE_STATE,
    ...initialState,
  }));
  const [scan, setScan] = useState<Catalog | null>(null);
  const [panel,setPanel]=useState<"groups"|"add"|null>(null);
  const [chosen,setChosen]=useState<string[]>([]);
  // 宿主固定对话后，窄阅读区优先保留论文和列表。用户手动展开或收起后尊重其选择。
  const [sidebarChoice,setSidebar]=useState<boolean>();
  // 以插件内容区的实测宽度判断窄窗：嵌入态等于 iframe 宽，独立态已扣除左侧导航。
  // 窄窗默认收起分组栏，把宽度还给列表与精读；用户手动展开或收起后尊重其选择。
  const [rootWidth,setRootWidth]=useState(()=>window.innerWidth);
  const rootRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const el=rootRef.current;
    if(!el) return;
    const sync=()=>setRootWidth(Math.round(el.getBoundingClientRect().width));
    sync();
    const observer=new ResizeObserver(sync);
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  const narrow=rootWidth<900;
  // Reserve the catalog minimum (352px), card padding, border and a scrollbar.
  const floatingGroups = rootWidth < useSideRailWidth() + 410;
  const [browseGroups, setBrowseGroups] = useState(false);
  const browsing = viewState.view === "browse";
  const sidebar = browsing ? browseGroups : sidebarChoice ?? !narrow;
  const showGroups = browsing ? setBrowseGroups : setSidebar;
  const [checked,setChecked]=useState<Set<string>>(new Set());
  const [preparing,setPreparing]=useState(false);
  const [matchAll,setMatchAll]=useState(false);
  const [page,setPage]=useState(0);
  const generation=useRef(0);
  const scopeId=bridge.scope.scopeId;
  const [briefRefresh,setBriefRefresh]=useState(0);
  const [reports, setReports] = useState<ReportIndex | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [handledOpenSeq, setHandledOpenSeq] = useState(0);
  const [opening, setOpening] = useState<{ seq: number; requestId: string; key: string; docTab?: LiteratureDocTab; page?: number }>();
  const [pdfJump, setPdfJump] = useState<{ seq: number; key: string; page: number }>();
  const [pdfError, setPdfError] = useState<{ seq: number; message: string }>();
  const reportsOpen = viewState.view === "briefings";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Active paper document content
  const loadImage = useMemo(() => literatureImages(bridge), [bridge, scopeId, refreshToken, briefRefresh]);
  const [docSaving, setDocSaving] = useState(false);
  const [pdfPage, setPdfPage] = useState<{ source: string; page: number } | null>(null);
  const [visibleSection, setVisibleSection] = useState<{ source: string; section: string } | null>(null);

  // Active briefing document
  const [newBriefingOpen, setNewBriefingOpen] = useState(false);
  const [newBriefingSlug, setNewBriefingSlug] = useState("");
  const [newBriefingTitle, setNewBriefingTitle] = useState("");

  // Corpus README modal
  const [readmeOpen, setReadmeOpen] = useState(false);
  const [readmeContent, setReadmeContent] = useState("");
  const [readmeSyncing, setReadmeSyncing] = useState(false);
  const readmeDialogRef = useDialog(readmeOpen, () => setReadmeOpen(false));
  const newBriefingDialogRef = useDialog(newBriefingOpen, () => setNewBriefingOpen(false));
  const modalOpen = readmeOpen || newBriefingOpen;

  // Excel / Windows-style resizable catalog table columns
  const DEFAULT_COL_WIDTHS = { round: 62, category: 78, title: 290, venue: 150, materials: 156 };
  const [colWidths, setColWidths] = useState<typeof DEFAULT_COL_WIDTHS>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("literature.colWidths.v1") || "null");
      if (saved && typeof saved === "object") return { ...DEFAULT_COL_WIDTHS, ...saved };
    } catch {
      // ignore storage errors
    }
    return DEFAULT_COL_WIDTHS;
  });

  const startColumnResize = (colKey: keyof typeof DEFAULT_COL_WIDTHS, event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width ?? colWidths[colKey];
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (e: MouseEvent) => {
      const nextWidth = Math.max(54, Math.min(960, startWidth + (e.clientX - startX)));
      setColWidths(prev => {
        const next = { ...prev, [colKey]: nextWidth };
        try {
          window.localStorage.setItem("literature.colWidths.v1", JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    };
    const onUp = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const resetColumnWidth = (colKey: keyof typeof DEFAULT_COL_WIDTHS) => {
    setColWidths(prev => {
      const next = { ...prev, [colKey]: DEFAULT_COL_WIDTHS[colKey] };
      try {
        window.localStorage.setItem("literature.colWidths.v1", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const searchInputRef = useRef<HTMLInputElement>(null);

  const lastNavSeqRef = useRef<number>(0);
  const viewStateRef = useRef<LiteratureViewState>(viewState);
  viewStateRef.current = viewState;

  const updateState = useCallback((patch: Partial<LiteratureViewState> | ((prev: LiteratureViewState) => LiteratureViewState)) => {
    setViewState(prev => {
      const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
      viewStateRef.current = next;
      onStateChange?.(next);
      return next;
    });
  }, [onStateChange]);

  const navigateState = useCallback((patch: Partial<LiteratureViewState>) => {
    if (openObjectRequest) {
      setHandledOpenSeq(openObjectRequest.seq);
      if (openObjectRequest.requestId && (opening?.seq === openObjectRequest.seq || openObjectRequest.seq > handledOpenSeq))
        onOpenResult?.({ requestId: openObjectRequest.requestId, ok: false, error: "已取消文献定位" });
    }
    setPdfJump(undefined);
    setOpening(undefined);
    const next = { ...viewStateRef.current, ...patch };
    viewStateRef.current = next;
    setViewState(next);
    onStateChange?.(next);
    onNavigate?.(
      {
        view: next.view,
        selectedKey: next.selectedKey,
        selectedBriefingSlug: next.selectedBriefingSlug,
      },
      "push",
    );
  }, [onStateChange, onNavigate, openObjectRequest, handledOpenSeq, opening, onOpenResult]);

  useEffect(() => {
    if (!navigationRequest || navigationRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navigationRequest.seq;
    const prev = viewStateRef.current;
    const next: LiteratureViewState = {
      ...prev,
      ...(navigationRequest.view !== undefined ? { view: navigationRequest.view } : {}),
      ...(navigationRequest.selectedKey !== undefined ? { selectedKey: navigationRequest.selectedKey } : {}),
      ...(navigationRequest.selectedBriefingSlug !== undefined
        ? { selectedBriefingSlug: navigationRequest.selectedBriefingSlug }
        : {}),
    };
    viewStateRef.current = next;
    setViewState(next);
    onStateChange?.(next);
  }, [navigationRequest, onStateChange]);

  const loadAll=useCallback(async(silent=false,refresh=true)=>{
    const seq=++generation.current;
    if(!silent)setLoading(true);
    setError(null);
    try {
      const result=await bridge.invoke<Catalog>("library.catalog",{scopeId,refresh});
      if(seq!==generation.current)return;
      setScan(result);
      const currentKeys = new Set(result.entries.map(p=>p.key));
      setChecked(prev=>new Set([...prev].filter(k=>currentKeys.has(k))));
      setChosen(ids=>ids.filter(id=>id==="ungrouped"||result.collections.some(g=>g.id===id)));
    }catch(e){if(seq===generation.current)setError(String(e));}
    finally{if(seq===generation.current)setLoading(false);}
  },[bridge,scopeId]);
  useEffect(()=>{
    setScan(null);setChosen([]);setChecked(new Set());setMatchAll(false);setPanel(null);setReports(null);
    void loadAll(false,false);
    return ()=>{generation.current++;};
  },[scopeId,loadAll]);
  const entries = scan?.entries ?? [];
  const issues = (scan?.backgroundManaged ? scan.localIssues : undefined) ?? scan?.issues ?? [];
  const warnings = (scan?.backgroundManaged ? scan.localWarnings : undefined) ?? scan?.warnings ?? [];
  const embedded = bridge.mode === "embedded";
  // 空语料与加载中不裸露筛选、分类、导出与分组：先给行动入口，有内容再给工具。
  const corpusLoading = scan === null && !error;
  const corpusEmpty = scan !== null && entries.length === 0;
  const showFilters = viewState.view !== "briefings" && !corpusLoading && !corpusEmpty;
  const readerList = useReaderList(viewState.view, browsing ? "论文列表" : "报告列表", browsing ? {
    collapsed: viewState.sidebarCollapsed,
    onCollapse: sidebarCollapsed => updateState({ sidebarCollapsed }),
    suspended: Boolean(showFilters && sidebar && scan),
    resume: () => setBrowseGroups(false),
  } : {});
  const briefingEntries = reports && "entries" in reports ? reports.entries : null;
  const openRequest = openObjectRequest && openObjectRequest.seq > handledOpenSeq ? openObjectRequest : null;
  const openClassification = openRequest ? classifyLiteratureOpenObjectRequest(openRequest) : null;
  const openNeedsCatalog = Boolean(
    openClassification
    && (openClassification.kind === "paper" || openClassification.kind === "unknown-key")
    && scan === null
    && error === null,
  );
  const openNeedsBriefingList = Boolean(
    openClassification
    && briefingEntries === null
    && reportError === null
    && (openClassification.kind === "briefing" || openClassification.kind === "unknown-key"),
  );
  // 每个工作区和刷新周期只保留一份计数和列表。旧版桥忽略 countOnly 时也能使用完整结果。
  const loadReports = useMemo(() => {
    const pending: { count?: Promise<ReportIndex>; list?: Promise<ReportIndex> } = {};
    return (full: boolean) => {
      if (pending.list) return pending.list;
      const key = full ? "list" : "count";
      return pending[key] ??= bridge.invoke<ReportIndex>("briefings.list", full ? undefined : { countOnly: true })
        .then(result => {
          if ("entries" in result) pending.list ??= Promise.resolve(result);
          return result;
        })
        .catch(error => {
          delete pending[key];
          throw error;
        });
    };
  }, [bridge, scopeId, briefRefresh, refreshToken]);
  useEffect(() => {
    let alive = true;
    setReportError(null);
    void loadReports(reportsOpen || openNeedsBriefingList)
      .then(result => { if (alive) setReports(result); })
      .catch(error => { if (alive) setReportError(String(error)); });
    return () => { alive = false; };
  }, [loadReports, reportsOpen, openNeedsBriefingList]);
  const lastRefresh=useRef(refreshToken);
  useEffect(()=>{
    if(refreshToken!==lastRefresh.current) void loadAll(true);
    lastRefresh.current=refreshToken;
  },[refreshToken,loadAll]);

  // Keyboard shortcut `/` to focus search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.key === "/" && !isImeComposing(e) && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pendingOnly = viewState.artifactFilter === "pendingDownloads";
  const selectMaterial = (artifactFilter: string) => {
    updateState({ artifactFilter });
    if (artifactFilter === "pendingDownloads") void loadAll(true);
  };
  useEffect(() => {
    if (!pendingOnly || viewState.view === "briefings") return;
    const refresh = () => void loadAll(true);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [pendingOnly, viewState.view, loadAll]);

  const scopedEntries = useMemo(() => {
    const q = viewState.search.trim().toLowerCase();
    const sets=chosen.map(id=>new Set(id==="ungrouped"?scan?.ungrouped:scan?.collections.find(g=>g.id===id)?.keys));
    return entries.filter(entry => {
      if(sets.length&&!(matchAll?sets.every(s=>s.has(entry.key)):sets.some(s=>s.has(entry.key))))return false;
      if (viewState.groupFilter && (entry.group ?? "") !== viewState.groupFilter) return false;
      if (viewState.roundFilter && String(entry.provenance.surveyRound ?? "") !== viewState.roundFilter) return false;
      if (q) {
        const hay = [
          entry.key,
          entry.name ?? "",
          entry.summary ?? "",
          entry.groupNames?.join(" ")??entry.group ?? "",
          entry.keyInfo.venue ?? "",
          String(entry.keyInfo.year ?? ""),
          entry.keyInfo.doi ?? "",
          entry.keyInfo.arxivId ?? "",
          entry.keyInfo.authors.join(" "),
          entry.keyInfo.keywords.join(" "),
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, viewState.search, viewState.groupFilter, viewState.roundFilter, chosen, matchAll, scan]);
  const progress = useMemo(() => downloadProgress(viewState.categoryFilter
    ? scopedEntries.filter(entry => entry.category === viewState.categoryFilter)
    : scopedEntries), [scopedEntries, viewState.categoryFilter]);
  const materialEntries = useMemo(() => {
    const problems = new Set(scan?.issues.map(issue => issue.key));
    return scopedEntries.filter(entry => {
      switch (viewState.artifactFilter) {
        case "pendingDownloads": return isPendingDownload(entry);
        case "pdf": return entry.files.pdf;
        case "noPdf": return !entry.files.pdf;
        case "ai": return entry.files.aiReport;
        case "human": return entry.files.humanReport;
        case "issues": return problems.has(entry.key) || materialIssues(entry).length > 0;
        default: return true;
      }
    });
  }, [scopedEntries, viewState.artifactFilter, scan]);
  const filteredEntries = useMemo(() => {
    const sorted = materialEntries.filter(entry => !viewState.categoryFilter || entry.category === viewState.categoryFilter);
    sorted.sort((a, b) => {
      switch (viewState.sortBy) {
        case "roundDesc":
          return (b.provenance.surveyRound ?? 0) - (a.provenance.surveyRound ?? 0) || (b.keyInfo.year ?? 0) - (a.keyInfo.year ?? 0);
        case "roundAsc":
          return (a.provenance.surveyRound ?? 999) - (b.provenance.surveyRound ?? 999) || (b.keyInfo.year ?? 0) - (a.keyInfo.year ?? 0);
        case "yearDesc":
          return (b.keyInfo.year ?? 0) - (a.keyInfo.year ?? 0);
        case "yearAsc":
          return (a.keyInfo.year ?? 9999) - (b.keyInfo.year ?? 9999);
        case "group":
          return (a.group ?? "zzz").localeCompare(b.group ?? "zzz") || a.key.localeCompare(b.key);
        case "title":
          return (a.name ?? a.key).localeCompare(b.name ?? b.key);
        default: {
          const ai = a.category ? CATEGORY_ORDER.indexOf(a.category) : 99;
          const bi = b.category ? CATEGORY_ORDER.indexOf(b.category) : 99;
          if (ai !== bi) return ai - bi;
          return (b.keyInfo.year ?? 0) - (a.keyInfo.year ?? 0);
        }
      }
    });
    return sorted;
  }, [materialEntries, viewState.sortBy, viewState.categoryFilter]);
  useEffect(()=>setPage(0),[chosen,matchAll,viewState.search,viewState.categoryFilter,viewState.roundFilter,viewState.artifactFilter,viewState.groupFilter]);
  const pages=Math.max(1,Math.ceil(filteredEntries.length/50));
  const currentPage=Math.min(page,pages-1);

  const selectedEntry = useMemo(
    () => filteredEntries.find(e => e.key === viewState.selectedKey) ?? filteredEntries[0] ?? null,
    [entries, filteredEntries, viewState.selectedKey],
  );

  const applyOpenObject = useCallback((target: LiteratureOpenObjectTarget) => {
    const prev = viewStateRef.current;
    if (target.kind === "paper") {
      const visible = filteredEntries.some(entry => entry.key === target.paperKey);
      if (
        visible
        && prev.view === "browse"
        && prev.selectedKey === target.paperKey
        && prev.docTab === target.docTab
      ) return;
      const next: LiteratureViewState = {
        ...prev,
        view: "browse",
        selectedKey: target.paperKey,
        docTab: target.docTab,
        ...(visible ? {} : {
          search: "",
          groupFilter: "",
          categoryFilter: "",
          roundFilter: "",
          artifactFilter: "",
        }),
      };
      if (!visible) {
        setChosen([]);
        setMatchAll(false);
      }
      viewStateRef.current = next;
      setViewState(next);
      onStateChange?.(next);
      return;
    }
    if (prev.view === "briefings" && prev.selectedBriefingSlug === target.slug) return;
    const next: LiteratureViewState = { ...prev, view: "briefings", selectedBriefingSlug: target.slug };
    viewStateRef.current = next;
    setViewState(next);
    onStateChange?.(next);
  }, [filteredEntries, onStateChange]);

  // open-object 来自宿主聊天定位：只匹配已知数据，不刷新目录，也不回推 nav-push，避免历史循环。
  useEffect(() => {
    if (!openRequest || !openClassification) return;
    if (openNeedsCatalog || openNeedsBriefingList) return;
    setHandledOpenSeq(openRequest.seq);
    const target = resolveLiteratureOpenObject(openRequest, entries, briefingEntries, scan?.issues);
    const blocked = panel || newBriefingOpen || preparing || docSaving;
    const { requestId, seq, page } = openRequest;
    if (!target || blocked) {
      setOpening(undefined);
      if (requestId) onOpenResult?.({
        requestId, ok: false,
        error: blocked ? "请先完成当前编辑，再打开文献" : "无法唯一定位文献，请检查对象标识、文件路径和页码",
      });
      return;
    }
    setReadmeOpen(false);
    if (target.kind !== "paper" || target.paperKey !== pdfJump?.key) setPdfJump(undefined);
    if (target.kind === "paper" && page !== undefined) {
      setPdfPage(null);
      setPdfJump({ seq, key: target.paperKey, page });
    }
    if (requestId) setOpening({
      seq, requestId, key: targetContextKey(target),
      ...(target.kind === "paper" ? { docTab: target.docTab } : {}),
      ...(page ? { page } : {}),
    });
    applyOpenObject(target);
  }, [openRequest, openClassification, openNeedsCatalog, openNeedsBriefingList, entries, briefingEntries, scan?.issues, applyOpenObject,
    panel, newBriefingOpen, preparing, docSaving, onOpenResult, pdfJump]);

  const groupedEntries = useMemo(() => {
    const map = new Map<string, LiteratureCorpusEntry[]>();
    for (const entry of filteredEntries) {
      let label: string;
      if(viewState.groupBy==="group"){
        for(const name of entry.groupNames?.length?entry.groupNames:["未分组"]){
          const bucket=map.get(name)??[];
          bucket.push(entry);map.set(name,bucket);
        }
        continue;
      }
      else if (viewState.groupBy === "year") label = entry.keyInfo.year ? String(entry.keyInfo.year) : "未知年份";
      else if (viewState.groupBy === "round") label = entry.provenance.surveyRound ? `第 ${entry.provenance.surveyRound} 轮` : "未标注轮次";
      else label = entry.category ? (CATEGORY_LABELS[entry.category] ?? entry.category) : "未分类";
      const bucket = map.get(label) ?? [];
      bucket.push(entry);
      map.set(label, bucket);
    }
    return [...map.entries()];
  }, [filteredEntries, viewState.groupBy]);

  // Load selected paper doc / record
  const currentDocRelPath = useMemo(() => {
    if (!selectedEntry || selectedEntry.looseFile) return null;
    if (viewState.docTab === "ai") return `${selectedEntry.directory}/report-ai.md`;
    if (viewState.docTab === "human") return `${selectedEntry.directory}/report-human.md`;
    return null;
  }, [selectedEntry, viewState.docTab]);

  const paperPath = viewState.view !== "browse" || !selectedEntry || selectedEntry.looseFile ? null
    : viewState.docTab === "record" ? `${selectedEntry.directory}/record.json` : currentDocRelPath;
  const paper = useSelectedText(bridge, paperPath, selectedEntry, viewState.drafts);
  const { content: docContent, loading: docLoading, editing: docEditMode, setEditing: setDocEditMode } = paper;

  const activeDraftKey = currentDocRelPath ?? "";
  const activeDraftValue = activeDraftKey && activeDraftKey in viewState.drafts
    ? viewState.drafts[activeDraftKey]!
    : docContent;
  const docIsDirty = docEditMode && activeDraftValue !== docContent;

  const saveText = async (path: string, content: string, reader: ReturnType<typeof useSelectedText>) => {
    const draft = viewState.drafts[path];
    await bridge.fs.writeText(path, content);
    reader.saved(content, viewStateRef.current.drafts[path] === draft);
    // 写入期间继续输入的内容仍是下一份草稿。
    updateState(prev => {
      if (prev.drafts[path] !== draft) return prev;
      const drafts = { ...prev.drafts };
      delete drafts[path];
      return { ...prev, drafts };
    });
  };

  const saveCurrentDoc = async () => {
    if (!currentDocRelPath) return;
    setDocSaving(true);
    try {
      await saveText(currentDocRelPath, activeDraftValue, paper);
      bridge.ui.toast("已保存文档", "success");
      void loadAll(true);
    } catch (err) {
      bridge.ui.toast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setDocSaving(false);
    }
  };

  // Load selected briefing
  const reportCount = reports && "count" in reports ? reports.count : briefingEntries?.length;
  const selectedBriefing: LiteratureBriefingEntry | null = useMemo(
    () => briefingEntries?.find(b => b.slug === viewState.selectedBriefingSlug) ?? briefingEntries?.[0] ?? null,
    [briefingEntries, viewState.selectedBriefingSlug],
  );

  const briefing = useSelectedText(bridge, reportsOpen ? selectedBriefing?.relativePath ?? null : null, selectedBriefing, viewState.drafts);
  const { content: briefingContent, editing: briefingEditMode, setEditing: setBriefingEditMode } = briefing;
  const briefingReady = reportsOpen && !!selectedBriefing && !briefing.loading && !briefing.failed;

  const saveBriefing = async () => {
    if (!selectedBriefing) return;
    const draft = viewState.drafts[selectedBriefing.relativePath] ?? briefingContent;
    try {
      await saveText(selectedBriefing.relativePath, draft, briefing);
      bridge.ui.toast("报告已保存", "success");
      setBriefRefresh(n=>n+1);
    } catch (err) {
      bridge.ui.toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  const createBriefing = async () => {
    const slug = newBriefingSlug.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, "-").replace(/^-+|-+$/g, "");
    if (!slug) {
      bridge.ui.toast("请输入有效的报告英文标识（slug）", "error");
      return;
    }
    const heading = newBriefingTitle.trim() || slug;
    const rel = `literature/briefings/${slug}.md`;
    const template = `# ${heading}\n\n## 研究问题与范围\n\n## 主流技术路线对比\n\n| 路线 / 代表工作 | 核心机制 | 优势 | 局限 |\n|---|---|---|---|\n| — | — | — | — |\n\n## 关键趋势与研究空白\n\n## 参考文献索引\n`;
    try {
      await bridge.fs.writeText(rel, template);
      setNewBriefingOpen(false);
      setNewBriefingSlug("");
      setNewBriefingTitle("");
      setBriefRefresh(n=>n+1);
      updateState({ selectedBriefingSlug: slug });
      bridge.ui.toast(`已创建报告：${rel}`, "success");
    } catch (err) {
      bridge.ui.toast(err instanceof Error ? err.message : "创建失败", "error");
    }
  };

  const openReadmeModal = async () => {
    setReadmeOpen(true);
    try {
      const res = await bridge.invoke<{ exists: boolean; content: string }>("readme.read");
      setReadmeContent(res.exists ? res.content : "尚未生成 `literature/README.md`，点击下方「按当前扫描刷新总表」即可生成。");
    } catch (err) {
      setReadmeContent(err instanceof Error ? err.message : "读取失败");
    }
  };

  const syncReadme = async () => {
    setReadmeSyncing(true);
    try {
      const res = await bridge.invoke<{ content: string; entries: number }>("readme.sync");
      setReadmeContent(res.content);
      bridge.ui.toast(`已按扫描同步 ${res.entries} 篇论文总览`, "success");
    } catch (err) {
      bridge.ui.toast(err instanceof Error ? err.message : "同步失败", "error");
    } finally {
      setReadmeSyncing(false);
    }
  };

  const handleProseClick = (path: string) => (event: React.MouseEvent<HTMLElement>) => {
    const rel = clickedMarkdownHref(event);
    if (!rel) return;
    if (/^https?:\/\//i.test(rel)) return void bridge.openExternalUrl(rel);
    if (/^dashbear:\/\//i.test(rel)) {
      if (bridge.host?.openLink) bridge.host.openLink(rel);
      else bridge.ui.toast("请在 DashBear 工作台中打开此链接", "info");
      return;
    }
    const resolved = resolveDocumentPath(documentPath(path), rel, bridge.scope.workspaceRoot);
    if (!resolved) return bridge.ui.toast("文件不在当前课题内或路径无效", "error");
    const match = briefingEntries?.find(item => documentPath(item.relativePath) === resolved);
    if (match) {
      setReadmeOpen(false);
      navigateState({ view: "briefings", selectedBriefingSlug: match.slug });
    } else if (bridge.host?.openFile) {
      bridge.host.openFile(resolved);
    } else if (bridge.openWorkspaceFile) {
      bridge.openWorkspaceFile(resolved);
    } else if (resolved.startsWith("literature/")) {
      window.open(bridge.resolveAssetUrl(resolved), "_blank", "noopener,noreferrer");
    } else {
      bridge.ui.toast("请在文献目录中查看该文件", "info");
    }
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const entry of materialEntries) {
      const key = entry.category ?? "uncategorized";
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [materialEntries]);

  const externalUrl = useExternalPdf(bridge, viewState.view === "browse" && (viewState.docTab === "pdf" || viewState.splitPdf) ? selectedEntry : null);
  const pageEntries = filteredEntries.slice(currentPage * 50, (currentPage + 1) * 50);
  const pageSelected = pageEntries.filter((p) => checked.has(p.key)).length;
  function mark(keys: string[], value: boolean) {
    setChecked((prev) => {
      const next = new Set(prev);
      for (const key of keys)
        if (value) next.add(key);
        else next.delete(key);
      return next;
    });
  }
  async function openReport(tab: "ai" | "human") {
    if (selectedEntry?.looseFile) {
      setPreparing(true);
      try {
        const result = await bridge.invoke<{ warnings?: string[] }>("library.prepare", {
          scopeId,
          key: selectedEntry.key,
          pdfPath,
        });
        await loadAll(true);
        if (result.warnings?.length) bridge.ui.toast(result.warnings.join(" · "), "error");
        else bridge.ui.toast("已将 PDF 整理到独立论文目录", "success");
      } catch (error) {
        bridge.ui.toast(String(error), "error");
        return;
      } finally {
        setPreparing(false);
      }
    }
    updateState({ docTab: tab });
  }
  const pdfPath = selectedEntry
    ? selectedEntry.directory + "/" + (selectedEntry.looseFile ?? selectedEntry.pdfFile ?? "paper.pdf")
    : "";
  const pdfAssetUrl = selectedEntry?.files.pdf
    ? bridge.resolveAssetUrl(pdfPath)
    : externalUrl;

  const pdfContextSource = viewState.view === "browse" && selectedEntry
    ? `${selectedEntry.key}:${pdfPath}`
    : "";
  const jump = viewState.view === "browse" && pdfJump && pdfJump.key === selectedEntry?.key ? pdfJump : undefined;
  const handlePdfPageChange = useCallback((nextPage: number) => {
    const source = pdfContextSource;
    if (!source || !Number.isFinite(nextPage) || nextPage < 1) return;
    const page = Math.floor(nextPage);
    setPdfPage(prev => (prev && prev.source === source && prev.page === page ? prev : { source, page }));
  }, [pdfContextSource]);
  const pdfPaneVisible = viewState.view === "browse"
    && Boolean(selectedEntry)
    && Boolean(pdfAssetUrl)
    && (viewState.docTab === "pdf" || viewState.splitPdf);
  const activePdfPage = pdfPaneVisible && pdfPage && pdfPage.source === pdfContextSource
    ? pdfPage.page
    : null;
  const comparingPdf = viewState.view === "browse"
    && viewState.docTab !== "pdf"
    && viewState.splitPdf
    && Boolean(pdfAssetUrl);

  const paperSectionSource = viewState.view === "browse" && selectedEntry
    ? `paper:${selectedEntry.key}:${viewState.docTab}`
    : "";
  const briefingDraft = selectedBriefing ? viewState.drafts[selectedBriefing.relativePath] : undefined;
  const paperSectionEnabled = Boolean(
    viewState.view === "browse"
    && selectedEntry
    && !selectedEntry.looseFile
    && (viewState.docTab === "ai" || viewState.docTab === "human")
    && !docLoading
    && !paper.failed
    && !docEditMode
    && !docIsDirty,
  );
  const briefingSectionEnabled = Boolean(
    viewState.view === "briefings"
    && selectedBriefing
    && briefingReady
    && !briefingEditMode
    && !briefingDraft,
  );
  const sectionContext = viewState.view === "briefings"
    ? { source: selectedBriefing ? `briefing:${selectedBriefing.slug}` : "", enabled: briefingSectionEnabled }
    : { source: paperSectionSource, enabled: paperSectionEnabled };
  const sectionContextRef = useRef(sectionContext);
  sectionContextRef.current = sectionContext;
  useEffect(() => {
    if (!sectionContext.enabled) {
      setVisibleSection(prev => (prev === null ? prev : null));
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const current = sectionContextRef.current;
      if (!current.enabled || !current.source) return;
      const root = document.querySelector<HTMLElement>(".literature-root");
      const scroller = root?.querySelector<HTMLElement>(
        current.source.startsWith("briefing:")
          ? ".literature-briefings-wrap .literature-doc-scroll"
          : ".literature-reader-body .literature-doc-scroll",
      );
      const heading = scroller ? nearestVisibleHeading(scroller) : null;
      setVisibleSection(prev => {
        if (!heading) return prev === null ? prev : null;
        return prev && prev.source === current.source && prev.section === heading
          ? prev
          : { source: current.source, section: heading };
      });
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.classList.contains("literature-doc-scroll")) return;
      if (!target.closest(".literature-root")) return;
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [
    sectionContext.source,
    sectionContext.enabled,
    docContent,
    briefingContent,
    docEditMode,
    briefingEditMode,
    briefingReady,
  ]);
  const activeSection = sectionContext.enabled
    && visibleSection
    && visibleSection.source === sectionContext.source
    ? visibleSection.section
    : null;

  // 首开或恢复时等目录/简报列表就绪再上报，避免先报错对象或短暂 null。
  const pageContextReady = !openRequest && (
    viewState.view === "catalog"
    || (viewState.view === "browse" && (scan !== null || error !== null))
    || (viewState.view === "briefings" && (briefingEntries !== null || reportError !== null))
  );
  const paperView: LiteraturePaperPageView = {
    docTab: viewState.docTab,
    comparingPdf,
    pdfPage: activePdfPage,
    section: activeSection,
  };
  const briefingView: LiteratureBriefingPageView = { section: activeSection };
  const pageContext = useMemo(
    () => (pageContextReady
      ? selectLiteraturePageContext({
          view: viewState.view,
          entry: selectedEntry,
          briefing: selectedBriefing,
          drafts: viewState.drafts,
          paperView,
          briefingView,
        })
      : null),
    [
      pageContextReady,
      viewState.view,
      selectedEntry,
      selectedBriefing,
      viewState.drafts,
      viewState.docTab,
      comparingPdf,
      activePdfPage,
      activeSection,
    ],
  );
  const overlay = readmeOpen ? "readme" : newBriefingOpen ? "create" : panel ?? (!pageContextReady ? "loading" : null);
  const position = readingLocation(pageContext, viewState.view, paperView, overlay, pages ? currentPage + 1 : 0, pendingOnly);
  const pageContextKey = pageContextSignature(position);
  const pageContextCallbackRef = useRef(onPageContextChange);
  pageContextCallbackRef.current = onPageContextChange;
  useEffect(() => {
    pageContextCallbackRef.current?.(position);
  }, [pageContextReady, pageContextKey, onPageContextChange]);
  useEffect(() => {
    if (!opening || opening.seq !== openObjectRequest?.seq || !pageContextReady) return;
    const { requestId, page, key, seq } = opening;
    const error = pageContext?.key !== key || (opening.docTab && viewState.docTab !== opening.docTab)
      ? "文献定位已取消"
      : page && pdfError?.seq === seq ? pdfError.message : undefined;
    if (!error && page && activePdfPage !== page) return;
    if (error || !pageContext) onOpenResult?.({ requestId, ok: false, error: error || "未找到文献" });
    else onOpenResult?.({ requestId, ok: true, key: pageContext.key });
    setOpening(undefined);
  }, [opening, openObjectRequest, pageContextReady, pageContext, activePdfPage, pdfError, viewState.docTab, onOpenResult]);
  useEffect(() => () => {
    pageContextCallbackRef.current?.(null);
  }, []);

  const copyMaterialLink = async () => {
    if (!pageContext) return;
    try {
      const page = viewState.docTab === "pdf" && selectedEntry?.files.pdf ? activePdfPage : null;
      await navigator.clipboard.writeText(literatureObjectLink(pageContext, page));
      bridge.ui.toast("已复制材料链接", "success");
    } catch { bridge.ui.toast("无法写入剪贴板", "error"); }
  };

  return (
    <div className="literature-root" data-testid="literature-workspace" ref={rootRef}>
      {panel&&scan&&<LibraryPanel key={scopeId} scan={scan} bridge={bridge} start={panel} close={()=>setPanel(null)} refresh={()=>void loadAll(true)}/>}
      <div className="literature-body" {...(modalOpen ? { inert: true } : {})}>
      <header className="literature-toolbar">
        <div className="literature-toolbar-left">
          <h1 className="literature-title">{title ?? (embedded ? "文献" : "DashBear 文献")}</h1>
          <div className="db-seg" role="tablist" aria-label="文献视图">
            <button
              type="button"
              role="tab"
              aria-selected={viewState.view === "catalog"}
              className={`db-seg-btn ${viewState.view === "catalog" ? "active" : ""}`}
              onClick={() => navigateState({ view: "catalog" })}
            >
              整体列表
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewState.view === "browse"}
              className={`db-seg-btn ${viewState.view === "browse" ? "active" : ""}`}
              onClick={() => navigateState({ view: "browse" })}
            >
              分门别类
            </button>
            <button
              type="button"
              role="tab"
              data-document-reports=""
              aria-selected={viewState.view === "briefings"}
              className={`db-seg-btn ${viewState.view === "briefings" ? "active" : ""}`}
              onClick={() => navigateState({ view: "briefings" })}
            >
              报告 ({reportCount ?? (reportError ? "—" : "…")})
            </button>
          </div>
        </div>

        {showFilters && (
          <div className="db-search-box literature-search">
            <span aria-hidden>⌕</span>
            <input
              ref={searchInputRef}
              value={viewState.search}
              onChange={e => updateState({ search: e.target.value })}
              onKeyDown={e => {
                // 回车结束搜索；输入法组字时的回车只确认候选字，不能让输入框失焦。
                if (!isConfirmEnter(e)) return;
                e.preventDefault();
                e.currentTarget.blur();
              }}
              placeholder="搜索标题、要点、作者、场馆、DOI、arXiv"
              title="按 / 聚焦搜索"
              aria-label="搜索文献"
            />
          </div>
        )}

        <div className="literature-toolbar-actions">
          {showFilters && !sidebar && <button className="db-btn" title="展开分组导航" onClick={()=>showGroups(true)}>分组 {chosen.length||""}</button>}
          {viewState.view === "briefings" && (
            <button type="button" className="db-btn primary" onClick={() => setNewBriefingOpen(true)}>
              新建报告
            </button>
          )}
          {!(corpusEmpty && viewState.view === "catalog") && <button className="db-btn primary" disabled={!scan} onClick={()=>setPanel("add")}>＋ 收录论文</button>}
          {embedded ? (
            // 宿主顶栏已有课题名、全局刷新与「打开文献主页」，这里不再重复壳层信息。
            <MoreMenu items={[
              { label: "语料总览", onSelect: () => void openReadmeModal() },
              ...(pageContext ? [{ label: "复制材料链接", onSelect: () => void copyMaterialLink() }] : []),
              {
                label: loading ? "扫描中…" : "重新扫描",
                disabled: loading,
                onSelect: () => { void loadAll(false); setBriefRefresh(n=>n+1); },
              },
            ]} />
          ) : (
            <>
              <button type="button" className="db-btn" onClick={() => void openReadmeModal()}>
                语料总览
              </button>
              <button type="button" className="db-btn" onClick={() => {void loadAll(false);setBriefRefresh(n=>n+1);}} disabled={loading}>
                {loading ? "扫描中…" : "刷新"}
              </button>
            </>
          )}
        </div>
      </header>

      {showFilters && (
        <div className="literature-filter-bar">
          <button
            type="button"
            className={`db-btn sm${pendingOnly ? " primary" : ""}`}
            disabled={!scan}
            aria-pressed={pendingOnly}
            title="当前筛选范围内，尚无本地 PDF 且未登记外部引用的论文。再次点击显示全部材料。"
            onClick={() => selectMaterial(pendingOnly ? "" : "pendingDownloads")}
          >
            待下载论文 {scan ? progress.pendingDownloads : "…"}
          </button>

          <select
            className="db-select"
            value={viewState.roundFilter}
            onChange={e => updateState({ roundFilter: e.target.value })}
            aria-label="按轮次筛选"
          >
            <option value="">全部轮次</option>
            {(scan?.rounds ?? []).map(r => (
              <option key={r.round} value={String(r.round)}>第 {r.round} 轮 ({r.entries})</option>
            ))}
          </select>

          <select
            className="db-select"
            value={viewState.artifactFilter}
            onChange={e => selectMaterial(e.target.value)}
            aria-label="按材料筛选"
          >
            <option value="">全部材料</option>
            <option value="pdf">有 PDF 正文</option>
            <option value="pendingDownloads">待下载论文</option>
            <option value="noPdf" title="包含已登记外部引用的论文">缺本地 PDF</option>
            <option value="ai">有 AI 精读</option>
            <option value="human">有人类笔记</option>
            <option value="issues">缺材料 / 异常</option>
          </select>

          <select
            className="db-select"
            value={viewState.sortBy}
            onChange={e => updateState({ sortBy: e.target.value })}
            aria-label="排序方式"
          >
            <option value="category">按角色与年份</option>
            <option value="roundDesc">按轮次（新优先）</option>
            <option value="roundAsc">按轮次（首轮优先）</option>
            <option value="yearDesc">按年份最新</option>
            <option value="yearAsc">按年份最早</option>
            <option value="group">按主题分组</option>
            <option value="title">按标题 A–Z</option>
          </select>

          {pages>1&&viewState.view==="catalog"&&<div className="lit-wrap">
            <button className="db-btn sm" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>上一页</button>
            {currentPage+1}/{pages}
            <button className="db-btn sm" disabled={currentPage+1>=pages} onClick={()=>setPage(currentPage+1)}>下一页</button></div>}
          <span className="literature-summary-stat">
            {scan && pendingOnly
              ? `共 ${progress.total} 篇`
              : scan
              ? `共 ${filteredEntries.length}/${scan.counts.entries} 篇`
              : "正在读取…"}
            {scan && (
              <span className="literature-summary-extra">
                {pendingOnly
                  ? ` · 本地 PDF ${progress.withPdf} · 外部引用 ${progress.externalReferences} · 待下载 ${progress.pendingDownloads}`
                  : ` · PDF ${scan.counts.withPdf} · AI精读 ${scan.counts.withAiReport} · 笔记 ${scan.counts.withHumanReport}`}
              </span>
            )}
          </span>
        </div>
      )}

      {(error || reportError) && (
        <div className="literature-issues-strip">
          <span className="db-dot err" />
          <span>扫描失败：{error || reportError}</span>
        </div>
      )}

      {issues.length > 0 && viewState.view !== "briefings" && (
        <div className="literature-issues-strip">
          <span className="db-dot warn" />
          <span>
            扫描发现 {issues.length} 项磁盘事实异常：{issues.slice(0, 3).map(item => `${item.key}(${item.kind})`).join("、")}
          </span>
        </div>
      )}

      {viewState.view!=="briefings" && <div className="lit-library-layout" data-floating-groups={floatingGroups}>
      {/* VIEW 1: CATALOG */}
      {viewState.view === "catalog" && (
        <div className="literature-catalog-wrap">
          {warnings.map(w=><div className="literature-issues-strip" key={w}>{w}</div>)}
          {corpusLoading ? (
            <div className="literature-empty">
              <span>正在读取文献库…</span>
            </div>
          ) : corpusEmpty ? (
            <div className="literature-empty literature-empty-corpus">
              <strong>当前工作区尚未收录论文</strong>
              <span>将 PDF 放入 literature/papers/ 或其子文件夹，刷新后即可查看；也可以直接收录论文。</span>
              <div className="literature-empty-actions">
                <button type="button" className="db-btn primary" onClick={()=>setPanel("add")}>＋ 收录论文</button>
                <button type="button" className="db-btn" onClick={() => {void loadAll(false);setBriefRefresh(n=>n+1);}}>刷新</button>
              </div>
            </div>
          ) : (
            <>
              <div className="literature-cat-row">
                <div className="literature-cat-strip">
                  <button
                    type="button"
                    className={`literature-cat-chip ${viewState.categoryFilter === "" ? "active" : ""}`}
                    onClick={() => updateState({ categoryFilter: "" })}
                  >
                    全部 <span>{materialEntries.length}</span>
                  </button>
                  {CATEGORY_ORDER.map(cat => (
                    <button
                      key={cat}
                      type="button"
                      className={`literature-cat-chip ${viewState.categoryFilter === cat ? "active" : ""}`}
                      onClick={() => updateState({ categoryFilter: viewState.categoryFilter === cat ? "" : cat })}
                    >
                      {CATEGORY_LABELS[cat]} <span>{categoryCounts[cat] ?? 0}</span>
                    </button>
                  ))}
                </div>
                <ExportControls bridge={bridge} keys={[...checked]} total={filteredEntries.length}
                  selectAll={()=>mark(filteredEntries.map(p=>p.key),true)} clear={()=>setChecked(new Set())}/>
              </div>
              <div className="literature-table-card" key={JSON.stringify([chosen,currentPage])}>
                {filteredEntries.length === 0 ? (
                  <div className="literature-empty">
                    <strong>{pendingOnly && progress.total ? "当前范围没有待下载论文" : "没有匹配的文献"}</strong>
                    <span>
                      {pendingOnly ? "再次点击「待下载论文」查看全部材料，或调整其他筛选条件。" : "调整上方搜索词或筛选条件后重试。"}
                    </span>
                  </div>
                ) : (
                  <div className="literature-table-viewport">
                  <table className="literature-table" data-testid="literature-catalog-table"
                    style={{
                      "--round": `${colWidths.round}px`,
                      "--category": `${colWidths.category}px`,
                      "--title": colWidths.title === DEFAULT_COL_WIDTHS.title ? undefined : `${colWidths.title}px`,
                      "--venue": `${colWidths.venue}px`,
                      "--materials": `${colWidths.materials}px`,
                    } as React.CSSProperties}>
                    <colgroup>
                      <col className="lit-col-check" />
                      <col className="lit-col-round" />
                      <col className="lit-col-category" />
                      <col className="lit-col-title" />
                      <col className="lit-col-venue" />
                      <col className="lit-col-materials" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th><input type="checkbox" aria-label="全选本页" title="全选本页"
                          ref={el=>{if(el) el.indeterminate=pageSelected>0 && pageSelected<pageEntries.length;}}
                          checked={pageSelected===pageEntries.length}
                          onChange={e=>mark(pageEntries.map(p=>p.key),e.target.checked)}/></th>
                        {([
                          ["round", "轮次"],
                          ["category", "角色"],
                          ["title", "论文与核心要点"],
                          ["venue", "场馆 / 年份"],
                          ["materials", "材料现状"],
                        ] as Array<[keyof typeof DEFAULT_COL_WIDTHS, string]>).map(([key, label]) => (
                          <th key={key} className="literature-th-resizable">
                            <span className="literature-th-label">{label}</span>
                            <span
                              className="literature-col-resizer"
                              data-col-resizer={key}
                              onMouseDown={e => startColumnResize(key, e)}
                              onDoubleClick={() => resetColumnWidth(key)}
                              title="拖拽调整列宽，双击重置"
                            />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {pageEntries.map(entry => (
                        <tr
                          key={entry.key}
                          className={checked.has(entry.key)?"lit-checked":""}
                          onClick={() => navigateState({
                            selectedKey: entry.key,
                            view: "browse",
                            docTab: entry.files.aiReport ? "ai" : (entry.files.pdf||entry.reference) ? "pdf" : "record",
                          })}
                        >
                          <td onClick={e=>e.stopPropagation()}>
                            <input type="checkbox" aria-label={"选择论文 "+(entry.name||entry.key)} checked={checked.has(entry.key)}
                              onChange={e=>mark([entry.key],e.target.checked)}/>
                          </td>
                          <td>
                            {entry.provenance.surveyRound
                              ? <span className="db-pill">R{entry.provenance.surveyRound}</span>
                              : <span className="literature-paper-dash">—</span>}
                          </td>
                          <td>
                            <span className={`db-pill ${entry.category ? (CATEGORY_TONE[entry.category] ?? "") : ""}`}>
                              {entry.category ? (CATEGORY_LABELS[entry.category] ?? entry.category) : "未分类"}
                            </span>
                          </td>
                          <td>
                            <div className="literature-paper-title" title={entry.name || entry.key}>{entry.name || entry.key}</div>
                            <div className="literature-paper-summary" title={entry.summary || undefined}>{entry.summary || "尚无简介"}</div>
                            <div className="literature-paper-compact">
                              <span className="literature-paper-role">
                                {entry.provenance.surveyRound && `R${entry.provenance.surveyRound} · `}
                                {entry.category ? (CATEGORY_LABELS[entry.category] ?? entry.category) : "未分类"} ·{" "}
                              </span>
                              {[entry.keyInfo.year, entry.keyInfo.venue, ...(entry.groupNames ?? [])].filter(Boolean).join(" · ") || "—"}
                            </div>
                          </td>
                          <td>
                            <div className="literature-paper-venue" title={entry.keyInfo.venue || undefined}>
                              {entry.keyInfo.venue || "—"}
                            </div>
                            <div
                              className="literature-paper-year"
                              title={[entry.keyInfo.year ?? "—", ...(entry.groupNames ?? [])].join(" · ")}
                            >
                              {entry.keyInfo.year ?? "—"} {entry.groupNames?.join(" · ")}
                            </div>
                          </td>
                          <td>
                            <div className="literature-materials">
                              <span className={`db-pill ${entry.files.pdf ? "green" : ""}`} title={entry.facts.checkedAt ?? undefined}>
                                {entry.files.pdf ? "PDF" : entry.reference ? "外部引用" : pendingLabel(entry)}
                              </span>
                              {externalPaperUrl(entry) && (
                                <button type="button" className="db-btn sm" onClick={event => {
                                  event.stopPropagation();
                                  void bridge.openExternalUrl(externalPaperUrl(entry)!);
                                }}>原文链接 ↗</button>
                              )}
                              {pendingOnly && (
                                <button type="button" className="db-btn sm" title={entry.directory + "/paper.pdf"} onClick={event => {
                                  event.stopPropagation();
                                  void bridge.fs.openInOs(entry.directory);
                                }}>打开目录</button>
                              )}
                              {entry.files.aiReport && <span className="db-pill blue">AI 精读</span>}
                              {entry.files.humanReport && <span className="db-pill purple">人类笔记</span>}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW 2: BROWSE & READ */}
      {viewState.view === "browse" && (
        <div className="literature-browse-wrap" {...readerList.layout}>
          <section className="literature-reader-pane">
            {!selectedEntry ? (
              <div className="literature-empty">
                <strong>选择一篇论文</strong>
                <span>从右侧论文列表选择，或切回「整体列表」浏览全部论文。</span>
                {readerList.toggle}
              </div>
            ) : (
              <>
                <div className="literature-reader-head">
                  <div className="literature-reader-title-row">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <h2 className="literature-reader-title">{selectedEntry.name || selectedEntry.key}</h2>
                    </div>
                    <div style={{ display: "flex", gap: 6, flex: "none" }}>
                      {readerList.toggle}
                      {externalPaperUrl(selectedEntry) && (
                        <button
                          type="button"
                          className="db-btn sm"
                          onClick={() => void bridge.openExternalUrl(externalPaperUrl(selectedEntry)!)}
                        >
                          原文链接 ↗
                        </button>
                      )}
                      <button
                        type="button"
                        className="db-btn sm"
                        onClick={() => void bridge.fs.openInOs(selectedEntry.directory)}
                      >
                        打开目录
                      </button>
                    </div>
                  </div>
                  <div className="literature-reader-meta">
                    {selectedEntry.category && (
                      <span className={`db-pill ${CATEGORY_TONE[selectedEntry.category] ?? ""}`}>
                        {CATEGORY_LABELS[selectedEntry.category] ?? selectedEntry.category}
                      </span>
                    )}
                    {selectedEntry.provenance.surveyRound && (
                      <span className="db-pill">
                        R{selectedEntry.provenance.surveyRound}
                        {selectedEntry.provenance.discoveredVia ? ` · ${VIA_LABELS[selectedEntry.provenance.discoveredVia] ?? selectedEntry.provenance.discoveredVia}` : ""}
                      </span>
                    )}
                    {selectedEntry.keyInfo.authors.length > 0 && (
                      <span>{selectedEntry.keyInfo.authors.slice(0, 4).join(", ")}{selectedEntry.keyInfo.authors.length > 4 ? " 等" : ""}</span>
                    )}
                    {selectedEntry.keyInfo.venue && <span>· {selectedEntry.keyInfo.venue}</span>}
                    {selectedEntry.keyInfo.year && <span>· {selectedEntry.keyInfo.year}</span>}
                    {selectedEntry.groupNames && selectedEntry.groupNames.length > 0 && <span>· {selectedEntry.groupNames.join(" · ")}</span>}
                    {selectedEntry.facts.pdfBytes !== null && <span>· PDF {formatBytes(selectedEntry.facts.pdfBytes)}</span>}
                    {selectedEntry.provenance.discoveredInRun && bridge.host?.openRun && (
                      <button
                        type="button"
                        className="db-btn sm ghost"
                        onClick={() => bridge.host?.openRun?.(selectedEntry.provenance.discoveredInRun!)}
                      >
                        来源任务 {selectedEntry.provenance.discoveredInRun.slice(0, 12)}… →
                      </button>
                    )}
                  </div>
                  <ReadingChoice key={JSON.stringify([scopeId, selectedEntry.key, selectedEntry.reading])}
                    paper={selectedEntry} bridge={bridge} refresh={() => loadAll(true)} />
                </div>

                <div className="literature-reader-tabs">
                  <div className="db-seg">
                    <button
                      type="button"
                      className={`db-seg-btn ${viewState.docTab === "pdf" ? "active" : ""}`}
                      onClick={() => updateState({ docTab: "pdf" })}
                    >
                      PDF 正文
                    </button>
                    <button
                      type="button"
                      className={`db-seg-btn ${viewState.docTab === "ai" ? "active" : ""}`}
                      title={selectedEntry.looseFile ? "将此 PDF 整理到独立目录并打开精读页" : undefined}
                      disabled={preparing} onClick={() => void openReport("ai")}
                    >
                      AI 精读
                    </button>
                    <button
                      type="button"
                      className={`db-seg-btn ${viewState.docTab === "human" ? "active" : ""}`}
                      title={selectedEntry.looseFile ? "将此 PDF 整理到独立目录并打开笔记页" : undefined}
                      disabled={preparing} onClick={() => void openReport("human")}
                    >
                      人类笔记
                    </button>
                    <button
                      type="button"
                      className={`db-seg-btn ${viewState.docTab === "record" ? "active" : ""}`}
                      onClick={() => updateState({ docTab: "record" })}
                    >
                      规范记录
                    </button>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    {selectedEntry.files.pdf && viewState.docTab !== "pdf" && (
                      <button
                        type="button"
                        className={`db-btn sm ${viewState.splitPdf ? "primary" : ""}`}
                        onClick={() => updateState({ splitPdf: !viewState.splitPdf })}
                      >
                        {viewState.splitPdf ? "关闭对照 PDF" : "PDF 对照"}
                      </button>
                    )}
                    {selectedEntry.files.pdf && (
                      <button
                        type="button"
                        className="db-btn sm"
                        onClick={() => void bridge.fs.openInOs(pdfPath)}
                      >
                        外部打开 PDF
                      </button>
                    )}
                    {!selectedEntry.looseFile && (viewState.docTab === "ai" || viewState.docTab === "human") && (
                      <>
                        <DocumentModes
                          mode={docEditMode ? "edit" : "preview"}
                          change={m => setDocEditMode(m === "edit")}
                          disabled={!docEditMode && (docLoading || paper.failed)}
                          editLabel={docContent ? "编辑" : "新建笔记"}
                        />
                        {(docEditMode || docIsDirty) && (
                          <button type="button" className="db-btn sm primary" disabled={docSaving || !docIsDirty} onClick={() => void saveCurrentDoc()}>
                            {docSaving ? "保存中…" : "保存"}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className={`literature-reader-body ${viewState.splitPdf && pdfAssetUrl && viewState.docTab !== "pdf" ? "split-view" : ""}`}>
                  {(viewState.docTab === "pdf" || (viewState.splitPdf && pdfAssetUrl)) && (
                    pdfAssetUrl ? (
                      <PdfReader key={`${pdfContextSource}:${jump?.seq ?? 0}`} path={documentPath(pdfPath)}
                        className="literature-pdf-frame" src={pdfAssetUrl} title={selectedEntry.name || selectedEntry.key}
                        {...(jump && { initialPage: jump.page })} onPageChange={handlePdfPageChange}
                        onPageError={message => { if (jump) setPdfError({ seq: jump.seq, message }); }} />
                    ) : (
                      <div className="literature-empty">
                        <strong>{selectedEntry.reference?"外部原件需定位或正在核对":"尚未下载 PDF 正文"}</strong>
                        <span>{selectedEntry.reference?"可用 library locate 重新指定文件。":"该论文目录内暂未检测到 paper.pdf。"}</span>
                      </div>
                    )
                  )}

                  {viewState.docTab !== "pdf" && (
                    paper.failed && !docEditMode ? (
                      <div className="literature-empty">读取失败，请刷新后重试。</div>
                    ) : viewState.docTab === "record" ? (
                      <div className="literature-doc-scroll">
                        {docLoading ? (
                          <p style={{ color: "var(--muted)" }}>读取规范记录中…</p>
                        ) : (
                          <div className="db-prose">
                            <h3>规范记录（record.json）</h3>
                            {selectedEntry.summary && <blockquote><p>{selectedEntry.summary}</p></blockquote>}
                            <pre><code>{docContent || "（未找到 record.json）"}</code></pre>
                          </div>
                        )}
                      </div>
                    ) : selectedEntry.looseFile ? (
                      <div className="literature-empty">
                        <strong>这篇 PDF 尚无独立目录</strong>
                        <button className="db-btn" disabled={preparing} onClick={()=>void openReport(viewState.docTab==="ai"?"ai":"human")}>整理论文并打开</button>
                      </div>
                    ) : docLoading && !docEditMode ? (
                      <div className="literature-doc-scroll">
                        <p style={{ color: "var(--muted)" }}>读取中…</p>
                      </div>
                    ) : (
                      <MarkdownEditor
                        workspaceRoot={bridge.scope.workspaceRoot}
                        path={documentPath(activeDraftKey)}
                        className={docEditMode ? "literature-editor-wrap" : undefined}
                        mode={docEditMode ? "edit" : "preview"}
                        text={docEditMode ? activeDraftValue : docContent}
                        loadImage={loadImage}
                        previewClass="literature-doc-scroll"
                        onClick={handleProseClick(activeDraftKey)}
                        onChange={text => updateState(prev => ({
                          ...prev, drafts: { ...prev.drafts, [activeDraftKey]: text },
                        }))}
                        onSave={() => { if (docIsDirty && !docSaving) void saveCurrentDoc(); }}
                        placeholder={viewState.docTab === "human" ? "# 人工阅读笔记\n\n记录你的判断、质疑与实验灵感…" : "# AI 精读报告"}
                        emptyState={
                          <div className="literature-empty">
                            <strong>{viewState.docTab === "ai" ? "尚未生成 AI 精读报告" : "尚未记录人工笔记"}</strong>
                            <span>
                              {viewState.docTab === "ai"
                                ? "先用 library triage 分诊。仅核心论文通读正文后写入 report-ai.md，速览和偏题只留一句话定位。"
                                : "report-human.md 对 AI 严格只读，点击右上角「新建笔记」开始记录。"}
                            </span>
                          </div>
                        }
                      />
                    )
                  )}
                </div>
              </>
            )}
          </section>
          <aside className="literature-list-pane" {...readerList.panel}>
            <SideRailHandle />
            <div className="literature-list-head">
              <div className="db-seg">
                {(["category", "group", "year", "round"] as LiteratureGroupBy[]).map(g => (
                  <button
                    key={g}
                    type="button"
                    className={`db-seg-btn ${viewState.groupBy === g ? "active" : ""}`}
                    onClick={() => updateState({ groupBy: g })}
                  >
                    {g === "category" ? "角色" : g === "group" ? "主题" : g === "year" ? "年份" : "轮次"}
                  </button>
                ))}
              </div>
              {readerList.close}
            </div>

            <div className="literature-list-scroll">
              {groupedEntries.length === 0 ? (
                <div className="literature-empty">
                  <strong>暂无论文</strong>
                  <span>清空筛选条件或添加论文目录。</span>
                </div>
              ) : readerList.open && groupedEntries.map(([groupLabel, list]) => (
                <div key={groupLabel}>
                  <div className="literature-group-label">
                    <span>{groupLabel}</span>
                    <span>{list.length}</span>
                  </div>
                  {list.map(entry => (
                    <button
                      key={entry.key}
                      type="button"
                      className={`literature-list-item ${selectedEntry?.key === entry.key ? "active" : ""}`}
                      aria-current={selectedEntry?.key === entry.key ? "true" : undefined}
                      onClick={() => { navigateState({ selectedKey: entry.key }); readerList.select(); }}
                    >
                      <div className="literature-list-item-title">{entry.name || entry.key}</div>
                      <div className="literature-list-item-meta">
                        {entry.provenance.surveyRound && <span>R{entry.provenance.surveyRound}</span>}
                        {entry.keyInfo.year && <span>{entry.keyInfo.year}</span>}
                        {entry.keyInfo.venue && <span>{entry.keyInfo.venue}</span>}
                        {entry.files.pdf && <span>· PDF</span>}
                        {entry.files.aiReport && <span>· AI</span>}
                        {entry.files.humanReport && <span>· 笔记</span>}
                      </div>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {showFilters && sidebar && scan && <GroupSidebar key={scopeId} scan={scan} chosen={chosen} matchAll={matchAll}
        setMatchAll={setMatchAll} choose={ids=>{setChosen(ids);updateState({groupFilter:""});}}
        close={()=>showGroups(false)} manage={()=>setPanel("groups")}/>}
      </div>}
      {/* VIEW 3: DOMAIN BRIEFINGS */}
      {viewState.view === "briefings" && (
        <div className="literature-briefings-wrap" {...readerList.layout}>
          <section className="literature-reader-pane">
            {!selectedBriefing ? (
              <div className="literature-empty">
                <strong>报告与综述矩阵</strong>
                <span>用于沉淀多篇论文精读后的全景脉络、路线对比与研究空白（存放在 literature/briefings/）。</span>
                {readerList.toggle}
              </div>
            ) : (
              <>
                <div className="literature-reader-head">
                  <div className="literature-reader-title-row">
                    <div>
                      <h2 className="literature-reader-title">{selectedBriefing.title}</h2>
                      <div className="literature-reader-meta">
                        <code>{selectedBriefing.relativePath}</code>
                        <span>更新于 {selectedBriefing.updatedAt.replace("T", " ").slice(0, 16)}</span>
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      {readerList.toggle}
                      <DocumentModes
                        mode={briefingEditMode ? "edit" : "preview"}
                        change={m => setBriefingEditMode(m === "edit")}
                        disabled={!briefingEditMode && !briefingReady}
                      />
                      {briefingEditMode ? (
                        <button type="button" className="db-btn sm primary" onClick={() => void saveBriefing()}>保存</button>
                      ) : (
                        <button type="button" className="db-btn sm" onClick={() => void bridge.fs.openInOs(selectedBriefing.relativePath)}>
                          外部打开
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {briefing.failed ? <div className="literature-empty">简报读取失败，请刷新后重试。</div> :
                !briefingReady ? null : (
                  <MarkdownEditor
                    key={selectedBriefing.relativePath}
                    workspaceRoot={bridge.scope.workspaceRoot}
                    path={documentPath(selectedBriefing.relativePath)}
                    className={briefingEditMode ? "literature-editor-wrap" : undefined}
                    mode={briefingEditMode ? "edit" : "preview"}
                    loadImage={loadImage}
                    previewClass="literature-doc-scroll"
                    onClick={handleProseClick(selectedBriefing.relativePath)}
                    text={briefingEditMode ? (viewState.drafts[selectedBriefing.relativePath] ?? briefingContent) : briefingContent}
                    onChange={text => updateState(prev => ({
                      ...prev, drafts: { ...prev.drafts, [selectedBriefing.relativePath]: text },
                    }))}
                    onSave={() => void saveBriefing()}
                  />
                )}
              </>
            )}
          </section>
          <aside className="literature-list-pane" {...readerList.panel}>
            <SideRailHandle />
            <div className="literature-list-head">
              <span style={{ fontSize: 12, fontWeight: 600 }}>报告</span>
              <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{reportCount ?? "…"} 份</span>
              {readerList.close}
            </div>
            <div className="literature-list-scroll">
              {!briefingEntries ? (
                <div className="literature-empty">{reportError ? "报告列表加载失败" : "读取报告列表…"}</div>
              ) : briefingEntries.length === 0 ? (
                <div className="literature-empty">
                  <strong>暂无报告</strong>
                  <span>点击右上角「新建报告」，或让 AI 将报告写入 literature/briefings/*.md。</span>
                </div>
              ) : readerList.open && briefingEntries.map(item => (
                <button
                  key={item.slug}
                  type="button"
                  className={`literature-list-item ${selectedBriefing?.slug === item.slug ? "active" : ""}`}
                  aria-current={selectedBriefing?.slug === item.slug ? "true" : undefined}
                  onClick={() => { navigateState({ selectedBriefingSlug: item.slug }); readerList.select(); }}
                >
                  <div className="literature-list-item-title">{item.title}</div>
                  <div className="literature-list-item-meta">
                    <span>{item.updatedAt.slice(0, 10)}</span>
                    <span>· {formatBytes(item.bytes)}</span>
                  </div>
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}
      </div>

      {/* CORPUS README MODAL */}
      {readmeOpen && (
        <div className="db-modal-backdrop" onClick={() => setReadmeOpen(false)}>
          <div className="db-modal" role="dialog" aria-modal="true" aria-label="语料总览" tabIndex={-1} ref={readmeDialogRef}
            style={{ width: "min(820px, 94vw)" }} onClick={e => e.stopPropagation()}>
            <div className="db-modal-head">
              <h3>语料总览（literature/README.md）</h3>
              <button type="button" className="db-icon-btn" aria-label="关闭" title="关闭" onClick={() => setReadmeOpen(false)}>×</button>
            </div>
            <div className="db-modal-body">
              <MarkdownReader workspaceRoot={bridge.scope.workspaceRoot} path="literature/README.md" text={readmeContent} loadImage={loadImage} onClick={handleProseClick("README.md")} />
            </div>
            <div className="db-modal-foot">
              <button type="button" className="db-btn primary" disabled={readmeSyncing} onClick={() => void syncReadme()}>
                {readmeSyncing ? "同步中…" : "按当前扫描刷新总表"}
              </button>
              <button type="button" className="db-btn" onClick={() => setReadmeOpen(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* NEW BRIEFING MODAL */}
      {newBriefingOpen && (
        <div className="db-modal-backdrop" onClick={() => setNewBriefingOpen(false)}>
          <div className="db-modal" role="dialog" aria-modal="true" aria-label="新建报告" tabIndex={-1} ref={newBriefingDialogRef}
            style={{ width: "min(460px, 92vw)" }} onClick={e => e.stopPropagation()}>
            <div className="db-modal-head">
              <h3>新建报告</h3>
              <button type="button" className="db-icon-btn" aria-label="关闭" title="关闭" onClick={() => setNewBriefingOpen(false)}>×</button>
            </div>
            <div className="db-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, color: "var(--fg-2)" }}>文件标识（slug，英文/数字/连字符）</span>
                <input
                  className="db-input"
                  value={newBriefingSlug}
                  onChange={e => setNewBriefingSlug(e.target.value)}
                  onKeyDown={e => {
                    // 回车即创建；输入法组字时的回车只确认候选字。
                    if (!isConfirmEnter(e)) return;
                    e.preventDefault();
                    void createBriefing();
                  }}
                  placeholder="例如 fpga-packet-classification-2026"
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span style={{ fontSize: 12, color: "var(--fg-2)" }}>报告标题</span>
                <input
                  className="db-input"
                  value={newBriefingTitle}
                  onChange={e => setNewBriefingTitle(e.target.value)}
                  onKeyDown={e => {
                    if (!isConfirmEnter(e)) return;
                    e.preventDefault();
                    void createBriefing();
                  }}
                  placeholder="例如 FPGA 包分类硬件卸载报告"
                />
              </label>
            </div>
            <div className="db-modal-foot">
              <button type="button" className="db-btn" onClick={() => setNewBriefingOpen(false)}>取消</button>
              <button type="button" className="db-btn primary" onClick={() => void createBriefing()}>创建</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
