# DashBear 文献台插件（`dashbear-plugin-literature`）

DashBear 科研内核的「文献台」能力域插件，**独立仓库、独立构建、独立运行**。

| 项 | 值 |
|---|---|
| 插件 ID | `literature`（稳定技术 ID） |
| 展示名 | 文献台 |
| 独立小核名 | 文献台 |
| 宿主入口 | `dist/dashbear-entry.js`（导出 `createDashBearPlugin`） |
| 独立小核 CLI | `dist/standalone/cli.js` |
| 前端产物 | `dist-ui/index.html`（独立主页与 iframe 嵌入共用同一份） |
| 工作区资产目录 | `<课题工作区>/literature/` |

本仓库**物理自包含**：自带 `package.json`、依赖、构建产物与注册清单，**不属于任何宿主 npm workspace**，**零 `@dashbear/*` 依赖**，可整体剪切到任意目录独立运行。

## 1. 作为插件被内核加载（「添加路径」）

内核的插件发现逻辑见宿主仓库的 `shared/plugin-discovery.cjs`（dashbear-research）：插件**不再来自固定的 `plugins/` 目录**，而是由内核配置里的 `plugins.paths` 显式声明。

1. **只认显式路径**：内核配置 `config.json` → `plugins: { "enabled"?: string[], "paths"?: string[] }`；相对路径按**配置文件所在目录**解析为绝对路径，内核与桌面同一语义。
2. **每条路径的语义**：该路径自身含 `dashbear-plugin.json` → 视为一个插件；否则扫描它的**一级子目录**，每个含清单的子目录算一个插件。
3. **动态 `import()` 清单里的 `entry`**（相对插件根目录），要求导出 `createDashBearPlugin(options?)`；路径不存在、清单非法、入口未编译或 id 重复**只记录诊断，不阻塞内核启动与其它插件**。
4. **未配置任何路径** → 主干零插件，只暴露 34 个核心 `research_*` 工具。

因为本仓库的**仓库根目录就是插件根目录**（根目录直接放 `dashbear-plugin.json`），添加方式就是把这个绝对路径交给内核：

### 方式 A：在管理台设置页的「插件发现路径」卡片里添加（推荐）

添加本仓库的绝对路径，桌面侧会立即重扫并刷新插件清单。

### 方式 B：直接改内核配置

```json
{
  "plugins": {
    "paths": ["D:/workspace/AI-Research/dashbear-plugin-literature"]
  }
}
```

写入配置后**桌面侧立即重扫**；内核的 MCP 工具面只在进程启动时装配一次，因此**需要重启内核**，新插件才会出现在工具列表里。

> 旧的 `<projectRoot>/plugins` 默认目录与环境变量 `DASHBEAR_PLUGINS_DIR` 已不再支持，请改用 `plugins.paths`。

### 加载后内核会做什么

- 注册第一层发现指引（清单里的 `layer1`）与 10 个 `literature_*` MCP 工具；
- 在侧栏以 `iframe` 方式渲染插件自带前端（`ui.mode = "iframe"`，加载 `dist-ui/index.html`）；
- 在课题概览挂载 `overview.summary` 扩展点；
- 「连接与设置」面板可一键把独立小核的 MCP 端点登记到 Codex / DeepSeek Harness / MiniMax Code / Antigravity。

## 2. 独立构建

```bash
npm install
npm run build
```

构建产物：

| 路径 | 说明 |
|---|---|
| `dist/dashbear-entry.js` | 宿主入口，导出 `createDashBearPlugin` |
| `dist/standalone/cli.js` | 独立小核 CLI 入口 |
| `dist-ui/index.html` | 前端入口（独立主页 + iframe 嵌入） |

分步脚本：`npm run build:server`（仅后端 `tsc` + 资源拷贝）、`npm run build:ui`（仅前端 `vite build`）、`npm run dev`（`tsx` 直跑 CLI）。

> 构建提示：仓库使用 TypeScript 7，`tsconfig.json` 里显式声明了 `"types": ["node]"`（TS7 不再自动引入 `@types/*`）。`undici` 是**可选**运行时依赖（仅系统代理下载时按需加载，失败自动回退原生 `fetch`），其类型面在 `src/types/undici.d.ts` 中声明。

## 3. 独立运行

```bash
npm run build
node dist/standalone/cli.js --root <工作目录> --port 37631 --open
```

或 `npm start`（等价于 `node dist/standalone/cli.js`）。

| 参数 | 说明 |
|---|---|
| `--root <dir>` | 默认工作目录（扫描文献语料的根） |
| `--port <n>` | 监听端口，默认 `37631` |
| `--config <file>` | 配置文件路径 |
| `--open` | 启动后自动打开浏览器 |

服务同时提供：

- **MCP 端点** `http://127.0.0.1:<port>/mcp`（Streamable HTTP，Bearer Token 保护），服务名 `dashbear-plugin-literature`；
- **独立主页** `http://127.0.0.1:<port>/`（即 `dist-ui/`）；
- **本地管理 API** `/api/state`、`/api/clients*`、`/api/workspaces/*`、`/api/bridge/*`。

### 环境变量

| 变量 | 说明 |
|---|---|
| `DASHBEAR_LITERATURE_KERNEL_TOKEN` | MCP Bearer Token（登记到各 AI 客户端时使用） |
| `DASHBEAR_LITERATURE_CONFIG` | 配置文件路径 |
| `DASHBEAR_LITERATURE_CROSSREF_MAILTO` | Crossref / OpenAlex polite pool 联系邮箱 |
| `DASHBEAR_LITERATURE_CODEX_EXE` | Codex CLI 可执行文件路径 |
| `DASHBEAR_LITERATURE_MCODE_MCP_CONFIG` | MiniMax Code 的 `mcp.json` 路径 |
| `DASHBEAR_LITERATURE_ANTIGRAVITY_MCP_CONFIG` | Antigravity 的 `mcp_config.json` 路径 |
| `DASHBEAR_LITERATURE_DSH_HOME` | DeepSeek Harness 主目录 |
| `DASHBEAR_LITERATURE_SKIP_USER_ENV` | 设为 `1` 时不写用户级环境变量 |

## 4. 目录结构

```text
dashbear-plugin-literature/
├── dashbear-plugin.json        # 唯一的 DashBear 注册清单（id: literature）
├── package.json                # 独立依赖（零宿主内核包）
├── index.html                  # 前端入口 HTML（Vite root）
├── vite.config.ts              # 前端构建配置（outDir: dist-ui）
├── tsconfig.json               # 后端构建配置（rootDir: src, outDir: dist）
├── src/
│   ├── dashbear-entry.ts       # 宿主入口胶水层：读清单 → 装配插件
│   ├── plugin.ts               # 插件装配（注册 MCP 工具 / 引导快照 / 桥接动作）
│   ├── manifest.ts             # 独立小核自用的内置清单快照
│   ├── mcp/literature-tools.ts # 10 个 literature_* 工具定义
│   ├── application/            # 应用服务层
│   ├── domain/                 # 领域模型（canonical record 等）
│   ├── core/                   # 检索 / 引文 / 下载 / 导出 / 语料扫描
│   ├── guidance/               # 引导正文与内置经验索引
│   ├── bridge/                 # 前端桥动作分发
│   ├── standalone/             # 独立小核：CLI / HTTP 服务 / 客户端登记
│   └── ui/                     # React 前端（独立主页 + iframe 嵌入共用）
├── guidance/                   # 内置经验正文（Markdown，随构建拷贝到 dist/guidance）
├── scripts/copy-assets.mjs     # 构建期资源拷贝
├── dist/                       # 后端构建产物
└── dist-ui/                    # 前端构建产物
```

运行时目录（不入库）：`runs/`（Run 记录）、`.dashbear/`（内核登记）、`literature/`（本仓库自带的语料样本）。

## 5. 工具清单（10 个）

| 工具 | 能力 |
|---|---|
| `literature_get_guidance` | 四层经验入口：bootstrap / 分类 / 单条经验正文 |
| `literature_corpus` | 只读扫描 `<课题工作区>/literature/papers/**` 语料 |
| `literature_search` | 单源关键词检索（PubMed / arXiv / Crossref / OpenAlex / Semantic Scholar） |
| `literature_citations` | 前后向引文图扩展与多锚点共引 |
| `literature_resolve` | DOI / arXiv / PMID 标识解析与取证 |
| `literature_normalize` | 多来源原始记录 → 统一 canonical record |
| `literature_audit` | 记录校验与保守去重报告 |
| `literature_download` | 论文正文 PDF 下载与落地页预检 |
| `literature_verify_pdf` | 已下载 PDF 的论文身份核验 |
| `literature_export` | 导出 BibTeX / RIS / NBIB / ENW 引用文件 |

工具名一经发布不再更名；涉及文献调研、下载或精读时，先调用 `literature_get_guidance(category="bootstrap")` 获取完整工作哲学与目录约定。
