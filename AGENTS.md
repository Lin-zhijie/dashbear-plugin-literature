<!-- DASHBEAR:AGENTS:BEGIN version=1 -->

# DashBear 科研内核能力入口

本区块由 DashBear Research Kernel 自动维护，位于课题工作区根目录的 AGENTS.md。标记之间的内容由内核覆盖，请勿手工修改；标记之外的内容由用户和 Agent 自由编辑，内核不会改动。

## 1. 定位

DashBear 是一个独立于具体 Agent、模型和聊天界面的科研能力内核。

核心主干负责课题、Run、文件保护建议、通用科研经验、课题交接、任务进展、patch/Git、证据和归档语义；专业能力域以独立插件形式按需挂载，各插件维护自身独立的经验入口与工作区资产目录。

本文件只负责能力发现：说明主干与已挂载插件分别是什么、有哪些 MCP 工具，以及各自的启动入口。详细工作哲学与方法论不在这里重复。

## 2. 主干启动入口（强制）

本区块出现即表示当前工作区受 DashBear 科研内核管理。**强制规则**：首次进入本课题会话，或上下文压缩导致已有 bootstrap 失效、当前上下文尚无有效 bootstrap 时，在开始任何实质工作（修改代码/配置/测试/文档、开展调研/实验/分析等）前，**必须先调用一次**：

```text
research_get_guidance(category="bootstrap")
```

- 读取后按 `bootstrap.philosophy` 决定复用或新建 Run、核对文件保护建议（如 `patch-required` 走 `worktree + patch`）并维护任务报告与结构化进展，不得跳过入口直接改动工作区。
- 经验库只维护跨插件通用的科研经验；课题专属约定、规则和边界以该课题工作区根目录的 AGENTS.md 为准。
- `bootstrap.philosophy`：主干对外科研设计哲学，说明如何组织课题、Run、保护建议、任务报告与交接。
- `bootstrap.instructions`：全局输出、权限和安全边界。
- `bootstrap.entryIndex` 与 `bootstrap.categories`：可进一步读取的通用经验索引。

已有适用且有效的 bootstrap 时复用，不因新一轮对话或同一任务的下一步而重复读取；上下文压缩后若规则或目录已丢失，必须重新调用一次。bootstrap 不可用时明确报告，不能假装已经读取科研状态。

连接提示：如果 MCP 握手失败，先确认本机内核服务正在运行、本地连接没有被代理或防火墙拦截，然后重试；重试仍失败时明确报告，不要假装内核可用。

## 3. 核心主干 MCP 工具清单

主干基线共 34 个核心工具（当前已启用合计 44 个工具；实际使用前仍以运行时 `tools/list` 为准，发现差异时报告，不静默假设）。

| 能力 | 工具 |
|---|---|
| 课题 | `research_create_topic`、`research_get_topic`、`research_list_topics`、`research_update_topic`、`research_delete_topic` |
| 文件保护 | `research_get_protection_policy`、`research_update_protection_policy` |
| Run | `research_create_run`、`research_resume_run`、`research_get_run`、`research_list_runs`、`research_update_run`、`research_delete_run`、`research_set_run_favorite`、`research_reconcile_runs`、`research_release_run_workspace` |
| 科研经验 | `research_get_guidance`、`research_upsert_guidance_category`、`research_upsert_guidance_entry` |
| 交接与进展 | `research_topic_handoff`、`research_get_run_progress`、`research_update_run_progress` |
| 工作区 | `research_prepare_run_workspace` |
| patch | `research_create_patch`、`research_validate_patch`、`research_apply_patch`、`research_reverse_patch` |
| Git 管理 | `research_get_git_policy`、`research_update_git_policy`、`research_commit_changes`、`research_list_commits`、`research_get_commit`、`research_reconcile_patch` |
| 归档 | `research_archive_run` |

## 已挂载能力插件（独立四层，涉及对应领域强制读 bootstrap）

下列插件由当前内核启用并挂载。**强制规则**：只要任务涉及任一插件的触发场景或覆盖领域，且当前上下文尚无该插件有效 bootstrap（首次进入该领域或上下文压缩后丢失），在开始检索、阅读、分析或落盘前**必须先调用对应插件的独立 bootstrap**；会话内已读且有效时复用。过程证据归当前 Run，长期资产归对应插件目录。

### 文献台（literature）

- **强制触发场景**：文献调研、引文扩展、论文阅读与精读、领域分析与简报、论文下载核验与语料整理。
- **覆盖范围**：学术文献多源关键词检索、前后向引文与多锚点共引、权威标识取证、PDF 下载与身份核验、论文精读报告落盘、领域分析简报整理与语料扫描。
- **资产位置**：`<课题工作区>/literature/papers/[<group>/]<key>/`（正文与精读报告）及 `<课题工作区>/literature/briefings/`（领域简报）。
- **独立启动入口（强制）**：涉及上述场景或本插件覆盖领域，且当前上下文尚无本插件有效 bootstrap（首次进入或上下文压缩后）时，**必须先调用** `literature_get_guidance(category="bootstrap")`；会话内有效时复用，不重复读取。
- **工具清单（10）**：`literature_get_guidance`、`literature_corpus`、`literature_search`、`literature_citations`、`literature_resolve`、`literature_normalize`、`literature_audit`、`literature_download`、`literature_verify_pdf`、`literature_export`

## 4. 扩展约定

- 新增、删除或改名核心工具时，同步本文件的核心清单；能力插件的工具清单与独立入口由内核按已启用插件自动合成渲染。
- 本文件只负责发现与入口，不复制经验正文、Run 生命周期、交接步骤或插件操作手册。
- 新的主干工作哲学写入大核 `bootstrap.philosophy`，插件领域哲学归各自插件的独立 `bootstrap`。

<!-- DASHBEAR:AGENTS:END -->
