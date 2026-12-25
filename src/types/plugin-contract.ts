/**
 * 文献台插件内联精简版插件契约类型。
 *
 * 目的：让本插件仓库物理自包含（零宿主内核包依赖），同时与宿主插件契约保持
 * structural-compatible —— TypeScript 是结构化类型系统，双方无需共享运行时包即可完全契合。
 * 宿主权威契约以大核 packages/plugin-sdk/src/index.ts 为准；本文件是该契约的精简内联副本。
 */

import type { McpServer } from "@modelcontextprotocol/server";

export type PluginMode = "embedded" | "standalone";

export interface PluginCallerIdentity {
  id: string;
  kind: string;
  allowedRoots: readonly string[];
}

export interface PluginTraceEvent {
  traceId: string;
  tool: string;
  callerId: string;
  callerKind: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  ok: boolean;
  inputSummary: unknown;
  resultSummary?: unknown;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  steps: Array<{ name: string; at: string; detail?: Record<string, unknown> }>;
}

export interface PluginTraceSink {
  write(event: PluginTraceEvent): Promise<void>;
}

export interface PluginTraceRecorder {
  readonly traceId: string;
  step(name: string, detail?: Record<string, unknown>): void;
}

export interface WorkspaceScope {
  /** 嵌入模式为 topicId；独立模式为本地工作区标识 */
  scopeId: string;
  /** 真实工作区根目录绝对路径 */
  workspaceRoot: string;
  /** 展示名（课题名或目录名） */
  displayName: string;
}

export interface PluginRuntimeContext {
  readonly mode: PluginMode;
  resolveScope(
    input: { topicId?: string; workspaceRoot?: string },
    caller: PluginCallerIdentity,
  ): Promise<WorkspaceScope>;
  assertPathAllowed(caller: PluginCallerIdentity, targetPath: string): string;
  readonly runtimeDataDir: string;
  readonly traceSink: PluginTraceSink;
}

export interface PluginLayer1Exposure {
  /** 第一层展示标题，如 "文献台（literature）" */
  title: string;
  /** 覆盖范围与触发场景（精炼 1-2 句） */
  coverage: string;
  /** 命中即强制先读本插件 bootstrap 的典型场景关键词 */
  triggerScenarios?: readonly string[];
  /** 工作区资产目录约定 */
  assetLocation: string;
  /** 本插件独立的 bootstrap 入口调用示例 */
  bootstrapTool: string;
  /** 本插件注册的 MCP 工具名清单 */
  tools: readonly string[];
}

export interface PluginUiRegistration {
  /** 宿主承载方式；目前只支持 iframe */
  mode: "iframe";
  /** 插件自带前端构建产物目录（相对插件根目录） */
  distDir: string;
  /** 前端入口 HTML 文件名 */
  entryHtml: string;
  /** 嵌入模式附加的查询串（如 ?mode=embedded） */
  embedQuery?: string;
  links?: Array<{ kind: string; label: string; extensions?: string[] }>;
}

export interface PluginStandaloneRegistration {
  /** 独立主页入口按钮文案 */
  label: string;
  /** 独立小核 CLI 入口（相对插件根目录） */
  cliEntry: string;
  defaultPort: number;
  healthPath: string;
  switchWorkspacePath?: string;
  commandHint?: string;
}

export interface PluginOverviewRegistration {
  /** 课题概览通用扩展点 action 名（如 overview.summary） */
  action: string;
  title?: string;
}

export interface PluginArtifactWorkspaceRegistration {
  /** 解析单个产物定制化工作区的只读桥接动作名（推荐 "object.workspace"） */
  action: string;
  /** 列出当前课题下该插件全部产物工作区的只读桥接动作名（推荐 "object.workspaces"） */
  listAction?: string;
  /** 解析单个产物的活态引用/嵌入快照的只读桥接动作名（推荐 "object.asset"） */
  assetAction?: string;
}

export interface ArtifactAssetCitation {
  formattedGb7714?: string;
  authors?: string[];
  year?: string | number;
  venue?: string;
  doi?: string;
  pdfPath?: string;
  summary?: string;
}

export interface ArtifactAssetSnapshot {
  uri: string;
  pluginId: string;
  pluginName?: string;
  kind: string;
  key: string;
  title: string;
  revisionSha256: string;
  updatedAt?: string;
  workspaceDir?: string;
  readmePath?: string;
  citation?: ArtifactAssetCitation;
}

export interface ArtifactWorkspaceSubdir {
  name: string;
  purpose: string;
  exists: boolean;
}

export interface ArtifactWorkspaceDescriptor {
  pluginId: string;
  kind: string;
  key: string;
  title: string;
  relativeDir: string;
  absoluteDir: string;
  readmePath: string;
  readmeExists: boolean;
  recordPath: string;
  subdirs: ArtifactWorkspaceSubdir[];
  linkedRunIds?: string[];
  recentSummary?: string;
  updatedAt?: string;
}

export interface ArtifactWorkspaceSummary {
  pluginId: string;
  kind: string;
  key: string;
  title: string;
  relativeDir: string;
  readmePath: string;
  readmeExists: boolean;
  updatedAt?: string;
  recentSummary?: string;
}

export interface PluginManifest {
  expert?: { name: string; description: string; icon: string; instructions: string };
  cli?: {executable:string;catalog:string};
  /** 稳定技术 ID（如 "literature"） */
  id: string;
  /** 展示名（如 "文献台"） */
  displayName: string;
  /** 独立小核产品名（如 "文献台"） */
  standaloneName: string;
  version: string;
  description: string;
  /** 工作区专属子目录名（如 "literature"） */
  workspaceDir: string;
  /** 默认路径保护建议等级 */
  defaultProtection: "direct" | "patch-required" | "ephemeral";
  /** 侧栏图标标识 */
  uiIcon: string;
  /** 第一层紧凑发现指引 */
  layer1: PluginLayer1Exposure;
  /** 独立小核启动提示命令 */
  standaloneCommand: string;
  /** 插件自带前端（iframe 宿主模式）声明 */
  ui?: PluginUiRegistration;
  /** 独立小核声明 */
  standalone?: PluginStandaloneRegistration;
  /** 课题概览通用扩展点 */
  overview?: PluginOverviewRegistration;
  /** 以产物为中心的定制化工作区（Artifact Workspace）只读桥接声明 */
  artifactWorkspace?: PluginArtifactWorkspaceRegistration;
}

export interface PluginGuidanceCategoryMeta {
  id: string;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: readonly string[];
}

export type PluginGuidanceStatus = "active" | "disabled" | "archived";

export interface PluginGuidanceEntryMeta {
  id: string;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  taskTypes: readonly string[];
  stages: readonly string[];
  artifactTypes: readonly string[];
  triggers: readonly string[];
  prerequisites: readonly string[];
  acceptanceChecks: readonly string[];
  fileName: string;
  builtin?: boolean;
  overridden?: boolean;
  status?: PluginGuidanceStatus;
  updatedAt?: string;
}

export interface PluginGuidanceEntryFull extends PluginGuidanceEntryMeta {
  content: string;
  builtinContent?: string;
}

export interface PluginGuidanceSnapshot {
  pluginId: string;
  pluginTitle: string;
  bootstrapTool: string;
  philosophy: string;
  builtinPhilosophy?: string;
  customPhilosophy?: string;
  philosophyOverridden?: boolean;
  instructions: readonly string[];
  categories: readonly PluginGuidanceCategoryMeta[];
  entries: readonly PluginGuidanceEntryFull[];
}

export interface PluginRuntimeDependencyStatus {
  id: string;
  label: string;
  available: boolean;
  optional: boolean;
  detail: string;
}

export interface DashBearPlugin {
  registerExpertTools?(server: McpServer, scope: { readonly workspaceRoot: string; readonly topicRoot?: string; readonly residentRoot?: string; readonly taskId?: string }): void;
  getExpertGuidanceSnapshot?(): Promise<PluginGuidanceSnapshot>;
  readonly manifest: PluginManifest;
  registerMcpTools(
    server: McpServer,
    context: PluginRuntimeContext,
    caller: PluginCallerIdentity,
  ): void;
  getGuidanceSnapshot(mode?: PluginMode): Promise<PluginGuidanceSnapshot>;
  handleBridgeAction(
    scope: WorkspaceScope,
    action: string,
    payload: unknown,
  ): Promise<unknown>;
  checkRuntime(): Promise<PluginRuntimeDependencyStatus[]>;
}

/**
 * Frontend UI Host Bridge —— 与宿主大核、独立小核完全解耦的统一前端桥接口。
 */
export interface PluginHostBridge {
  readonly mode: PluginMode;
  readonly scope: WorkspaceScope;
  invoke<T = unknown>(action: string, payload?: unknown): Promise<T>;
  readonly fs: {
    readText(relativePath: string): Promise<{ exists: boolean; content: string; relativePath: string }>;
    writeText(relativePath: string, content: string): Promise<{ saved: boolean; bytes: number }>;
    openInOs(relativePath: string): Promise<void>;
  };
  resolveAssetUrl(relativePath: string): string;
  resolveWorkspaceImageUrl?(relativePath: string): string;
  openWorkspaceFile?(relativePath: string): void;
  openExternalUrl(url: string): Promise<void>;
  readonly ui: {
    toast(message: string, level?: "info" | "success" | "error"): void;
  };
  /** 仅嵌入宿主模式存在的可选渐进增强能力 */
  readonly host?: {
    openLink?(href: string): void;
    openRun?(runId: string): void;
    openFile?(relativePath: string): void;
  };
}

export class PluginError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "PluginError";
    this.code = code;
    this.details = details;
  }
}
