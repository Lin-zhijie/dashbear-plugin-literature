import type { PluginManifest } from "./types/plugin-contract.js";

export const LITERATURE_TOOL_NAMES = [
  "literature_get_guidance",
  "literature_corpus",
  "literature_search",
  "literature_citations",
  "literature_resolve",
  "literature_normalize",
  "literature_audit",
  "literature_download",
  "literature_verify_pdf",
  "literature_export",
] as const;

/**
 * 独立小核自用的内置清单快照。
 * 面向宿主的权威注册清单是插件根目录的注册文件（由 src/dashbear-entry.ts 读取）。
 */
export const LITERATURE_MANIFEST: PluginManifest = {
  id: "literature",
  displayName: "文献台",
  standaloneName: "文献台",
  version: "0.2.0",
  description: "学术文献多源检索、前后向引文与共引扩展、权威取证与全文下载核验、AI 精读落盘与领域简报工作台（独立小核名 文献台）。",
  workspaceDir: "literature",
  defaultProtection: "direct",
  uiIcon: "book",
  standaloneCommand: "node dist/standalone/cli.js --root <工作目录> --open",
  ui: {
    mode: "iframe",
    distDir: "./dist-ui",
    entryHtml: "index.html",
    embedQuery: "?mode=embedded",
  },
  standalone: {
    label: "文献台独立小核",
    cliEntry: "./dist/standalone/cli.js",
    defaultPort: 37631,
    healthPath: "/api/state",
    switchWorkspacePath: "/api/workspaces/active",
    commandHint: "node dist/standalone/cli.js --root <工作目录> --open",
  },
  overview: {
    action: "overview.summary",
    title: "文献台",
  },
  layer1: {
    title: "文献台（literature）",
    triggerScenarios: ["文献调研", "引文扩展", "论文阅读与精读", "领域分析与简报", "论文下载核验与语料整理"],
    coverage: "学术文献多源关键词检索、前后向引文与多锚点共引、权威标识取证、PDF 下载与身份核验、论文精读报告落盘、领域分析简报整理与语料扫描。",
    assetLocation: "`<课题工作区>/literature/papers/[<group>/]<key>/`（正文与精读报告）及 `<课题工作区>/literature/briefings/`（领域简报）。",
    bootstrapTool: 'literature_get_guidance(category="bootstrap")',
    tools: LITERATURE_TOOL_NAMES,
  },
};
