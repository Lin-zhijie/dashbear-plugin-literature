import { connectSideRail } from "@dashbear/ui-tokens/side-rail";
/**
 * 嵌入式宿主桥：把大核宿主（iframe 父窗口）的 postMessage 通道适配为统一的 PluginHostBridge。
 *
 * 协议 dashbear-plugin-bridge/v1：
 * - 插件 → 宿主：{protocol, instanceId, type:"ready"} / {type:"req", reqId, method, params} / {type:"event", event, payload}
 * - 宿主 → 插件：{type:"init", payload:{scope, theme, accent, title, refreshToken, assetUrlBase, navRequest?}}
 *                / {type:"res", reqId, ok:true, result} / {type:"res", reqId, ok:false, error:{code?, message}}
 *                / {type:"event", event, payload}
 */

import type { PluginHostBridge, WorkspaceScope } from "../types/plugin-contract.js";
import type { LiteratureOpenObjectPayload, LiteratureOpenResult, LiteraturePageContext } from "./page-context.js";

export const PLUGIN_BRIDGE_PROTOCOL = "dashbear-plugin-bridge/v1";

export interface EmbeddedBridgeInit {
  scope: WorkspaceScope;
  sideRailWidth?: number;
  theme: "light" | "dark";
  accent: string;
  title: string;
  refreshToken: number;
  assetUrlBase: string;
  navRequest?: { seq: number; state?: Record<string, unknown> };
}

export interface EmbeddedBridgeEventMap {
  theme: { theme: "light" | "dark"; accent: string };
  refresh: { refreshToken: number };
  scope: { scope: WorkspaceScope; title: string };
  "nav-apply": { seq: number; state: Record<string, unknown> };
  "open-object": LiteratureOpenObjectPayload;
}

export type EmbeddedBridgeEventName = keyof EmbeddedBridgeEventMap;

export interface EmbeddedBridgeEmitEventMap {
  "page-context": LiteraturePageContext | null;
  "open-object-result": LiteratureOpenResult;
  "open-link": { href: string };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 20_000;

function encodeAssetPath(relativePath: string): string {
  const clean = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
  return clean.split("/").filter(part => part.length > 0).map(encodeURIComponent).join("/");
}

export class PostMessageHostBridge implements PluginHostBridge {
  readonly mode = "embedded" as const;

  private readonly instanceId: string;
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly initListeners = new Set<(init: EmbeddedBridgeInit) => void>();
  private scopeValue: WorkspaceScope;
  private assetUrlBaseValue = "";
  private titleValue = "";
  private refreshTokenValue = 0;
  private themeValue: "light" | "dark" = "light";
  private accentValue = "graphite";
  private initValue: EmbeddedBridgeInit | null = null;
  private reqSeq = 0;

  constructor(options: {
    instanceId: string;
    scope?: WorkspaceScope;
    theme?: "light" | "dark";
    accent?: string;
    title?: string;
    refreshToken?: number;
    assetUrlBase?: string;
  }) {
    this.instanceId = options.instanceId;
    this.scopeValue = options.scope ?? { scopeId: "", workspaceRoot: "", displayName: "" };
    this.themeValue = options.theme ?? "light";
    this.accentValue = options.accent ?? "graphite";
    this.titleValue = options.title ?? "";
    this.refreshTokenValue = options.refreshToken ?? 0;
    this.assetUrlBaseValue = options.assetUrlBase ?? "";
    window.addEventListener("message", this.handleMessage);
    this.postToHost({ type: "ready" });
  }

  dispose(): void {
    window.removeEventListener("message", this.handleMessage);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("嵌入桥已卸载"));
    }
    this.pending.clear();
  }

  get scope(): WorkspaceScope {
    return this.scopeValue;
  }

  get title(): string {
    return this.titleValue;
  }

  get theme(): "light" | "dark" {
    return this.themeValue;
  }

  get accent(): string {
    return this.accentValue;
  }

  get refreshToken(): number {
    return this.refreshTokenValue;
  }

  get initialized(): boolean {
    return this.initValue !== null;
  }

  /** 注册 init 回调；若已完成握手则立即回放一次。 */
  onInit(listener: (init: EmbeddedBridgeInit) => void): () => void {
    this.initListeners.add(listener);
    if (this.initValue) listener(this.initValue);
    return () => this.initListeners.delete(listener);
  }

  on<K extends EmbeddedBridgeEventName>(
    event: K,
    listener: (payload: EmbeddedBridgeEventMap[K]) => void,
  ): () => void {
    const set = this.listeners.get(event) ?? new Set<(payload: unknown) => void>();
    const wrapped = listener as (payload: unknown) => void;
    set.add(wrapped);
    this.listeners.set(event, set);
    return () => {
      set.delete(wrapped);
    };
  }

  /** 插件 → 宿主：上抛事件。 */
  emit<K extends keyof EmbeddedBridgeEmitEventMap>(event: K, payload: EmbeddedBridgeEmitEventMap[K]): void;
  emit(event: string, payload?: unknown): void;
  emit(event: string, payload?: unknown): void {
    this.postToHost({ type: "event", event, payload: payload ?? null });
  }

  async invoke<T = unknown>(action: string, payload?: unknown): Promise<T> {
    return (await this.request("invoke", { action, payload },action==="library.ingest"?900_000:REQUEST_TIMEOUT_MS)) as T;
  }

  readonly fs = {
    readText: (relativePath: string): Promise<{ exists: boolean; content: string; relativePath: string }> =>
      this.request("fs.readText", { relativePath }) as Promise<{
        exists: boolean;
        content: string;
        relativePath: string;
      }>,
    writeText: (relativePath: string, content: string): Promise<{ saved: boolean; bytes: number }> =>
      this.request("fs.writeText", { relativePath, content }) as Promise<{ saved: boolean; bytes: number }>,
    openInOs: async (relativePath: string): Promise<void> => {
      await this.request("fs.openInOs", { relativePath });
    },
  };

  resolveAssetUrl(relativePath: string): string {
    const base = this.assetUrlBaseValue;
    if (!base) return relativePath;
    return base + encodeAssetPath(relativePath);
  }

  resolveWorkspaceImageUrl(relativePath: string): string {
    return this.resolveAssetUrl(relativePath) + "?workspace-image=1";
  }

  async openExternalUrl(url: string): Promise<void> {
    await this.request("openExternalUrl", { url });
  }

  readonly ui = {
    toast: (message: string, level?: "info" | "success" | "error"): void => {
      void this.request("ui.toast", { message, level }).catch(() => undefined);
    },
  };

  readonly host = {
    openLink: (href: string) => this.emit("open-link", { href }),
    openFile: (relativePath: string) => {
      void this.request("host.openFile", { relativePath }).catch(error => this.ui.toast(String(error), "error"));
    },
    openRun: (runId: string): void => {
      void this.request("host.openRun", { runId }).catch(() => undefined);
    },
  };

  private request(method: string, params?: unknown,timeout=REQUEST_TIMEOUT_MS): Promise<unknown> {
    const reqId = `${this.instanceId}-${++this.reqSeq}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`宿主未响应请求：${method}`));
      }, timeout);
      this.pending.set(reqId, { resolve, reject, timer });
      this.postToHost({ type: "req", reqId, method, params: params ?? null });
    });
  }

  private postToHost(payload: Record<string, unknown>): void {
    const message = {
      protocol: PLUGIN_BRIDGE_PROTOCOL,
      instanceId: this.instanceId,
      ...payload,
    };
    try {
      window.parent.postMessage(message, "*");
    } catch {
      // 宿主尚未挂载时忽略
    }
  }

  private readonly handleMessage = (event: MessageEvent): void => {
    if (event.source !== window.parent) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object") return;
    if (data.protocol !== PLUGIN_BRIDGE_PROTOCOL) return;
    if (data.instanceId !== this.instanceId) return;

    const type = typeof data.type === "string" ? data.type : "";
    if (type === "init") {
      this.applyInit((data.payload ?? {}) as Partial<EmbeddedBridgeInit>);
      return;
    }
    if (type === "res") {
      this.settleResponse(data);
      return;
    }
    if (type === "event") {
      this.dispatchEvent(data);
      return;
    }
    if (type === "req") {
      this.postToHost({
        type: "res",
        reqId: data.reqId,
        ok: false,
        error: {
          code: "UNSUPPORTED_METHOD",
          message: `嵌入桥不支持宿主请求的方法：${String(data.method ?? "")}`,
        },
      });
    }
  };

  private applyInit(payload: Partial<EmbeddedBridgeInit>): void {
    connectSideRail(payload.sideRailWidth, width => this.emit("side-rail-width", { width }));
    if (payload.scope) this.scopeValue = payload.scope;
    if (typeof payload.theme === "string") this.themeValue = payload.theme;
    if (typeof payload.accent === "string") this.accentValue = payload.accent;
    if (typeof payload.title === "string") this.titleValue = payload.title;
    if (typeof payload.refreshToken === "number") this.refreshTokenValue = payload.refreshToken;
    if (typeof payload.assetUrlBase === "string") this.assetUrlBaseValue = payload.assetUrlBase;

    const init: EmbeddedBridgeInit = {
      scope: this.scopeValue,
      theme: this.themeValue,
      accent: this.accentValue,
      title: this.titleValue,
      refreshToken: this.refreshTokenValue,
      assetUrlBase: this.assetUrlBaseValue,
      ...(payload.navRequest ? { navRequest: payload.navRequest } : {}),
    };
    this.initValue = init;
    for (const listener of [...this.initListeners]) listener(init);
    if (payload.navRequest) {
      this.dispatchNamed("nav-apply", {
        seq: payload.navRequest.seq,
        state: payload.navRequest.state ?? {},
      });
    }
  }

  private settleResponse(data: Record<string, unknown>): void {
    const reqId = typeof data.reqId === "string" ? data.reqId : "";
    const pending = this.pending.get(reqId);
    if (!pending) return;
    this.pending.delete(reqId);
    clearTimeout(pending.timer);
    if (data.ok === true) {
      pending.resolve(data.result);
      return;
    }
    const error = data.error as { message?: string } | undefined;
    pending.reject(new Error(error?.message ?? "宿主返回了未知错误"));
  }

  private dispatchEvent(data: Record<string, unknown>): void {
    const event = typeof data.event === "string" ? data.event : "";
    const payload = (data.payload ?? {}) as Record<string, unknown>;
    if (event === "side-rail-width" && this.initialized) connectSideRail(payload.width);
    if (event === "theme") {
      const theme = payload.theme === "dark" ? "dark" : "light";
      const accent = typeof payload.accent === "string" ? payload.accent : this.accentValue;
      this.themeValue = theme;
      this.accentValue = accent;
    } else if (event === "refresh") {
      const token = typeof payload.refreshToken === "number" ? payload.refreshToken : this.refreshTokenValue + 1;
      this.refreshTokenValue = token;
    } else if (event === "scope") {
      const scope = payload.scope as WorkspaceScope | undefined;
      if (scope) this.scopeValue = scope;
    }
    this.dispatchNamed(event, payload);
  }

  private dispatchNamed(event: string, payload: unknown): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch {
        // 单个监听器异常不影响其它监听器
      }
    }
  }
}

export function readEmbeddedInstanceId(): string {
  const fromQuery = new URLSearchParams(window.location.search).get("instanceId");
  if (fromQuery && fromQuery.trim().length > 0) return fromQuery.trim();
  return `literature-${Math.random().toString(36).slice(2, 10)}`;
}
