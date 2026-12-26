/**
 * 嵌入模式根组件：被大核宿主以 <iframe> 承载时渲染。
 *
 * 职责：建立 PostMessageHostBridge、跟随宿主主题/刷新/作用域/导航同步，
 * 并把插件内的导航动作上抛给宿主统一历史栈。
 */

import { isImeComposing } from "./ime.js";
import { watchDocumentSelection } from "@dashbear/document-kit";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PostMessageHostBridge,
  readEmbeddedInstanceId,
  type EmbeddedBridgeInit,
} from "./embedded-bridge.js";
import {
  pageContextSignature,
  type LiteratureOpenObjectRequest,
  type LiteratureOpenResult,
  type LiteraturePageContext,
} from "./page-context.js";
import { LiteratureWorkspace, type LiteratureViewState, type LiteratureNavLocation, type LiteratureNavRequest, type LiteratureViewTab } from "./LiteratureWorkspace.js";

function readQueryFlag(name: string): string | null {
  const value = new URLSearchParams(window.location.search).get(name);
  return value && value.length > 0 ? value : null;
}

function applyTheme(theme: string, accent: string): void {
  const root = document.documentElement;
  if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  else delete root.dataset.theme;
  if (accent) root.dataset.accent = accent;
  else delete root.dataset.accent;
}

// 首帧零闪烁：宿主把主题写进 iframe URL，这里在 React 挂载前就同步上色，
// 不必等 init 握手。index.html 的内联脚本已先行设置，这里是同一取值的兜底。
// 仅嵌入态执行：独立态的主题来自本机保存的选择，不能被 URL 缺省值清掉。
if (new URLSearchParams(window.location.search).get("mode") === "embedded") {
  applyTheme(readQueryFlag("theme") ?? "", readQueryFlag("accent") ?? "");
}

export const LiteratureEmbeddedRoot: React.FC = () => {
  const instanceId = useMemo(() => readEmbeddedInstanceId(), []);
  const bridge = useMemo(
    () =>
      new PostMessageHostBridge({
        instanceId,
        theme: (readQueryFlag("theme") === "dark" ? "dark" : "light") as "light" | "dark",
        accent: readQueryFlag("accent") ?? "graphite",
      }),
    [instanceId],
  );

  const [init, setInit] = useState<EmbeddedBridgeInit | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [navRequest, setNavRequest] = useState<LiteratureNavRequest | null>(null);
  const [openObjectRequest, setOpenObjectRequest] = useState<LiteratureOpenObjectRequest | null>(null);
  const openObjectSeqRef = useRef(0);
  const lastPageContextRef = useRef<string | null>(null);

  useEffect(() => {
    const offInit = bridge.onInit(next => {
      setOpenObjectRequest(null);
      setInit(next);
      applyTheme(next.theme, next.accent);
      setRefreshToken(next.refreshToken);
    });

    const offTheme = bridge.on("theme", payload => {
      applyTheme(payload.theme, payload.accent);
    });

    const offRefresh = bridge.on("refresh", payload => {
      setRefreshToken(payload.refreshToken);
    });

    const offScope = bridge.on("scope", payload => {
      setOpenObjectRequest(null);
      setInit(prev => (prev ? { ...prev, scope: payload.scope, title: payload.title || prev.title } : prev));
    });

    const offNavApply = bridge.on("nav-apply", payload => {
      setOpenObjectRequest(null);
      const state = payload.state ?? {};
      setNavRequest({
        seq: payload.seq,
        ...(typeof state.view === "string" ? { view: state.view as LiteratureViewTab } : {}),
        ...(state.selectedKey === null || typeof state.selectedKey === "string"
          ? { selectedKey: state.selectedKey as string | null }
          : {}),
        ...(state.selectedBriefingSlug === null || typeof state.selectedBriefingSlug === "string"
          ? { selectedBriefingSlug: state.selectedBriefingSlug as string | null }
          : {}),
      });
    });

    const offOpenObject = bridge.on("open-object", payload => {
      if (!bridge.initialized) return;
      setOpenObjectRequest({ ...payload, seq: ++openObjectSeqRef.current });
    });

    return () => {
      offInit();
      offTheme();
      offRefresh();
      offScope();
      offNavApply();
      offOpenObject();
      bridge.dispose();
    };
  }, [bridge]);

  // 鼠标侧键：iframe 内 preventDefault 后上抛给宿主统一历史栈。
  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) event.preventDefault();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return;
      event.preventDefault();
      bridge.emit("history-trigger", {
        direction: event.button === 3 ? "back" : "forward",
        source: "dom-mouse",
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // 输入法组字期间的按键归输入法，不能当作导航或快捷键。
      if (isImeComposing(event)) return;
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        bridge.emit("history-trigger", { direction: "back", source: "dom-keyboard" });
        return;
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        bridge.emit("history-trigger", { direction: "forward", source: "dom-keyboard" });
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        bridge.emit("shortcut", { key: "topic-switcher" });
      }
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [bridge]);

  const handleNavigate = useCallback(
    (location: LiteratureNavLocation, mode: "push" | "replace") => {
      bridge.emit("nav-push", {
        state: {
          view: location.view,
          selectedKey: location.selectedKey,
          selectedBriefingSlug: location.selectedBriefingSlug,
        },
        mode,
      });
    },
    [bridge],
  );

  useEffect(() => watchDocumentSelection(selection => {
    const range = document.getSelection();
    const bounds = selection && range?.rangeCount && !range.isCollapsed
      ? range.getRangeAt(0).getBoundingClientRect() : null;
    bridge.emit("document-selection", bounds
      ? { ...selection, top: bounds.top, right: bounds.right }
      : selection);
  }), [bridge]);

  const snapshot = useCallback((state: LiteratureViewState) => {
    bridge.emit("state-snapshot", { state });
  }, [bridge]);

  const reportOpenResult = useCallback((result: LiteratureOpenResult) => {
    bridge.emit("open-object-result", result);
  }, [bridge]);

  const reportPageContext = useCallback((context: LiteraturePageContext | null) => {
    const signature = `${bridge.scope.scopeId}\u0000${pageContextSignature(context)}`;
    if (lastPageContextRef.current === signature) return;
    lastPageContextRef.current = signature;
    bridge.emit("page-context", context);
  }, [bridge]);

  if (!init) {
    return (
      <div className="literature-embedded-waiting">
        <span>正在连接宿主…</span>
      </div>
    );
  }

  return (
    <div className="literature-embedded-root">
      <LiteratureWorkspace
        key={bridge.scope.scopeId}
        bridge={bridge}
        initialState={(init.navRequest?.state ?? {}) as Partial<LiteratureViewState>}
        onStateChange={snapshot}
        onPageContextChange={reportPageContext}
        openObjectRequest={openObjectRequest}
        onOpenResult={reportOpenResult}
        navigationRequest={navRequest}
        onNavigate={handleNavigate}
        refreshToken={refreshToken}
        title={init.title || "文献台"}
      />
    </div>
  );
};

export default LiteratureEmbeddedRoot;
