import type { PluginManifest } from "./types/plugin-contract.js";

export const LITERATURE_TOOL_NAMES = ["literature_get_guidance"] as const;

/**
 * 独立小核自用的内置清单快照。
 * 面向宿主的权威注册清单是插件根目录的注册文件（由 src/dashbear-entry.ts 读取）。
 */
export const LITERATURE_MANIFEST: PluginManifest = {
  cli:{"executable":"dashbear-literature","catalog":"./dist/cli/catalog.json"},
  id: "literature",
  displayName: "文献台",
  standaloneName: "文献台",
  version: "0.1.6",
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
    links: [
      { kind: "paper", label: "论文", extensions: [".pdf"] },
      { kind: "briefing", label: "领域简报" },
      { kind: "material", label: "文献材料", extensions: [".md"] },
    ],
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
  artifactWorkspace: {
    action: "object.workspace",
    listAction: "object.workspaces",
    assetAction: "object.asset",
  },
  layer1: {
    title: "文献台（literature）",
    triggerScenarios: ["文献调研", "引文扩展", "论文阅读与精读", "领域分析与简报", "论文下载核验与语料整理"],
    coverage: "学术文献多源关键词检索、前后向引文与多锚点共引、权威标识取证、待下载论文与进度查询、PDF 下载与身份核验、阅读分诊与核心论文精读、领域分析简报整理、论文入库、手动导入与智能多分组。启动指导的 cli.commands 列出本会话命令，cli.help 提供配套目录与示例。",
    assetLocation: "`<课题工作区>/literature/papers/[<group>/]<key>/`（正文与精读报告）及 `<课题工作区>/literature/briefings/`（领域简报）。",
    bootstrapTool:'literature_get_guidance(category="bootstrap")',
    tools: LITERATURE_TOOL_NAMES,
  },
};
