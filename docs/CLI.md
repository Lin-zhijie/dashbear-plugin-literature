# 文献插件命令行指南

[返回首页](../README.md) · [查询待下载论文](#查询待下载论文) · [导入与迁移](#导入与迁移) · [安装与维护](#安装与维护)

## 选择文献库

在研究项目根目录打开终端。以下示例中的 `--root .` 表示使用当前目录下的 `literature/`。如果已经进入 `literature/`，把 `--root .` 换成 `--library .`。省略两者时，CLI 读取独立版配置中选中的工作目录。切换课题时建议显式指定路径。

```sh
dashbear-literature doctor --json
dashbear-literature library list --root .
dashbear-literature library list --help
```

独立运行时，用 `dashbear-literature guide bootstrap --json` 读取文献库约定。挂载后，外部 AI 可[通过主命令读取指导](../README.md#让-ai-接手)，无需设置 MCP 客户端。下文业务示例中的 `dashbear-literature` 可换成 `dashbear plugin literature`，先用 `--help --json` 确认当前身份可用的命令。

## 查询待下载论文

在空的练习目录中，先登记一条书目，再查看第二轮还缺哪些正文。下面的例子不会下载 PDF。

```sh
dashbear-literature add --root . --arxiv-id 1706.03762 --round 2 --metadata-only
dashbear-literature library list --root . --round 2 --pending-downloads --json
```

| 返回字段 | 如何使用 |
| --- | --- |
| `downloadProgress` | 分页前的总数、本地 PDF 数、外部引用数和待下载数。可按 `--group` 或 `--round` 缩小范围。 |
| `entries[].key` 和 `targetPath` | 论文键和预期正文路径。路径相对项目根目录。 |
| `downloadStatus` 和 `checkedAt` | 上次记录的下载状态和检查时间。仅登记书目时可能为空。 |
| `reviewCandidate` | 相对工作目录的待复核路径。身份冲突时仅保留回执。 |
| `nextOffset` | 默认每页 20 条。将该值传给 `--offset` 获取下一页，返回 `null` 时结束。清单发生变化后从第一页重新查。 |

在线 `add` 使用 DOI、PMID 或 arXiv 编号补齐题名、作者、年份和出版物，优先保留用户输入。`--metadata-only` 仍会查书目，`--dry-run` 不联网。来源不可用时，已核验的 PDF 可补题名和作者，具体字段见 `evidence.pdfFields` 和 `field_sources`。

要补全文，可用原标识再次调用 `add`，或导入已取得的 PDF。文献插件按文件现状判断待下载状态。目录内已有 `paper.pdf` 或已登记外部引用的条目会移出清单。文件存在与身份核验是两项独立信息。

```sh
dashbear-literature add --root . --arxiv-id 1706.03762 --engine http
dashbear-literature library check --root . --hash
```

遇到访问验证时，请通过来源网站完成授权访问。需要查明原因时，用 `dashbear-literature library show KEY --root .` 查看记录，将 `KEY` 替换为论文键。底层 `download` 命令需要指定 `--output`，不会自动登记书目。

## 交接下载缺口

把缺正文的论文连同操作建议交给能访问原件的人，可直接导出。第一条默认导出所有匹配条目，显式指定 --limit 或 --offset 时保留分页。第二条检查整个库，包括失效的外部引用。两条命令都拒绝覆盖已有输出文件。

```sh
dashbear-literature library list --root . --pending-downloads --out gaps.json
dashbear-literature library check --root . --out check.json
```

`entries[].gap` 只解释已有失败证据。它包含分类 kind、能否重试 retryable、来源给出的等待提示 retryAfter、原因 reason、建议 nextAction 和合法替代线索 alternatives。空值表示没有足够证据，例如只登记了书目。查库不发起网络请求。开放获取（OA）链接仅为查询线索，仍须确认授权和论文身份。

| kind | 处理方式 |
|---|---|
| quota_exhausted_today | 当日额度已用完，换源或等重置 |
| rate_limited_retryable | 遵守 Retry-After，退避后重试 |
| source_unavailable | 保留故障回执，核对来源或换源 |
| paywall_manual | 由使用者在原站授权，或检查合法开放版本 |
| qa_mismatch | 身份错配或不可核验，人工复核标识和版本 |
| non_standard_source_patent | 由专利类型或明确错误码识别，按公开号查官方数据库 |

将下载回执的 manifest 放进 normalize 输入的 downloadEvidence，可保留 download_error、download_error_code、retry_after、full_text_status 及对应 field_sources。下载状态与论文身份分开记录，实际缺件以磁盘扫描为准。

## 下载环境与代理

`add` 默认使用 `--engine auto`。下载浏览器引擎依赖 Python、Playwright 和 Chromium，在文献插件能调用的 Python 环境中安装。纯 HTTP 下载可直接用 `--engine http`。

```sh
python -m pip install playwright
python -m playwright install chromium
```

- 校园网按出口 IP 授权时，优先使用默认直连。可以先在校园网浏览器中核实目标文章是否属于学校订阅范围。
- 需要通过机构指定的系统代理访问时，可给 `add` 加 `--use-system-proxy`。仅当本机已经正确配置代理时使用。代理出口可能与校园网不同。
- 网页依赖脚本加载下载按钮时，可用 `--engine browser`。如果返回 `verification_required`，请在可见浏览器内按网站要求验证，再将取得的 PDF 导入。此状态本身不能说明学校是否订阅。
- 收录时尽量提供可独立核对的 DOI、arXiv 编号或标题。只有链接且缺少独立身份信息时，即使取到了 PDF 也可能需要人工核对。

## 导入与迁移

将现有 PDF、基础 BibTeX、RIS、JSON 或 JSONL 文件放入 `incoming/`。先预览匹配结果，确认后再复制进库。

```sh
dashbear-literature import --root . --from ./incoming --dry-run
dashbear-literature import --root . --from ./incoming --mode copy
```

- **复制**会保留原件，并把 PDF 保存到论文目录。页面通过文件选择器或拖放导入时使用这种方式。
- **引用**是 CLI 导入的默认方式，省略 `--mode copy` 即可。原件仍在原目录，文献库记录目录别名和文件摘要，本机保存来源目录映射。
- **换电脑或移动原件**后，先用 `library check` 检查引用。用 `dashbear-literature library locate KEY --root . --from ./paper.pdf` 重新指定原件，程序会核对文件摘要。

## 补正文与标注

`materialState` 有四个值。none 尚无正文，reference 表示可解析的外部引用，brokenReference 表示路径或摘要核对失败，managed 表示库内已有正文。断链优先用 locate 按摘要重连，不重复下载。已有书目可通过以下命令补正文和标注。

```sh
dashbear-literature library attach KEY --root . --from ./paper.pdf
dashbear-literature library annotate KEY --root . --summary "给出评测基线" --category baseline --keywords "网络,吞吐量"
```

核验回执包含 `found` 和逐项证据，页码 0 表示文档级或无法定位。自动发布按以下三种结果处理。

- `verified` 表示强标识命中或首页题名与首作者同时相符，且无硬冲突。正文普通引用或模板作者不参与确认。
- `contradicted` 表示强标识冲突，或可信的首页题名与首作者同时不符。下载内容丢弃。
- `unconfirmed` 表示依据不足。有效 PDF 由 `add` 保存在 `literature/review/`，低层下载返回 `quarantinedPath`。请先核对候选和书目，补齐独立依据后重新核验。已有本地原件保持原位。

attach 用原记录的 DOI、arXiv 编号、题名和首作者中可用的字段核验。只有首作者相符不足以绑定。缺少可核验信息、身份不符、摘要变化或目录已存在正文时拒绝写入。引用转托管会将原 material 对象追加到 evidence.history。外部文件始终保留。低层 download 提供 --expect 时也先核验再发布，旧参数 --quarantine-on-mismatch 仅兼容解析。未给期望信息的低层下载只验证 PDF 结构，不能据此声称已绑定。

annotate 仅替换提供的 summary、category 和 keywords，类别沿用[入库指南](../guidance/corpus-practice.md)的七个值。关键词用逗号分隔或重复传 --keywords。标注与分诊在写锁内比对原文并原子替换，想同步总表可执行 library sync。详情页选择核心精读、背景速览或偏题排除，再填写可选说明并点「保存分诊」。嵌入和独立模式共用同一写入规则。

## 阅读分诊与材料核查

分诊记录一篇论文对当前问题的价值。先看题名、摘要和所需证据，再明确选择阅读深度。仅 `core` 核心论文在身份核验、通读正文后写 `report-ai.md`。背景速览 `skim` 和偏题 `excluded` 只在 `summary` 或 `reading.note` 留一句话定位。旧记录没有决定时为 `untriaged`，不从文件推断。

用 `library list` 给出的已建档论文目录键替换 KEY。散放 PDF 先用 `library prepare KEY --root .` 建档。直接指定一个位置 KEY 或重复传不同的 `--key` 时必须给出 `--depth`。普通分组只整理位置和关联，智能组可以筛选已有决定，两者都不能代替分诊。`untriaged` 只能用于筛选。

用 `schema library triage` 查结构。返回的 `input` 是默认值合并后的决定数组，`from` 是文件结构，`rules` 说明参数组合。帮助目录的 `requiredWhen` 表示条件必填。

```sh
dashbear-literature library list --root . --triage untriaged --json
dashbear-literature library triage KEY --root . --depth core --run run-1
dashbear-literature library triage --key KEY2 --key KEY3 --root . --depth skim --note "只提供背景"
dashbear-literature library triage --root . --from decisions.json
dashbear-literature library list --root . --core-pending
dashbear-literature library list --root . --qa-pending
dashbear-literature library list --root . --locator-missing
dashbear-literature library check --root . --hash
```

`--from` 接受非空 JSON 数组，不能同时给出位置 KEY 或 `--key`。每项为键字符串或带 key 的对象，逐项字段优先于命令行默认值。任一项缺 depth 就必须传 `--depth`。`--note` 和 `--run` 可选，提供时不得为空。传 `--from -` 从标准输入读取。

```json
[{"key":"KEY4","depth":"excluded","note":"研究人群不符"},{"key":"KEY5","depth":"core","run":"run-1"}]
```

命令在库锁内预检整批，拒绝重复 key、找不到或损坏的记录。每篇按原文比对后原子替换 `record.json` 的 `reading` 对象，内含 depth、决定时间 decidedAt 和可选 note、decidedInRun。再次分诊会替换上一次决定，未重新提供的说明与 Run ID 也会清除。批量写入遇到并发改动或磁盘错误时，已写入的记录会保留，重试前先核查。命令不创建报告、不动 PDF 和人工笔记。

`library list`、`library check` 和 `corpus` 每篇都返回从磁盘推导的 `attention`。

| 字段 | 含义 |
|---|---|
| triage | 上述四种筛选值，配合 --triage 使用 |
| corePending | core 且没有 AI 报告，与 PDF 是否可用无关 |
| locatorMissing | skim 或 excluded 缺少 summary 和 note |
| qaPending | 已有正文、外部引用或待复核候选，身份尚未核验通过 |
| downloadGap | 缺本地 PDF 且没有外部引用，与 --pending-downloads 一致 |

`next` 按分页前结果集列出非零的 untriaged、corePending、qaPending。每项提供 count、前 20 个 keys 和只读复查命令，三项都为空则省略。待分诊和缺少人工笔记均不算异常。check 另查引用失效、记录损坏、重复键和可选的哈希差异。报告存在仅代表文件在场，精读质量仍需核对正文。

## 检索、筛选与导出

### 同名程序提示未知命令

同一版本号可能对应两套命令。嵌入模式从 `literature_get_guidance(category="bootstrap")`，独立模式从配套程序的 `guide bootstrap --json` 获取 `cli`。`cli.commands` 列出当前身份可用的全部命令名。首次使用或版本变化时，复制 `cli.help` 查看同版完整目录、选项和示例。按需用该入口的子命令帮助或 `schema` 核对参数。即使版本号相同，PATH 同名程序也可能缺少命令。不要混用两个入口。

桌面专家使用会话绑定的 `DASHBEAR_EXPERT_CLI`，工作区由宿主指定。专家目录与本会话根帮助一致，不提供 `doctor` 和 `library locate`。

在专家会话外，可复制 `cli.doctor` 核对入口。另一个办法是在插件安装目录用 PowerShell 执行 `& '.\dist\cli\dashbear-literature.exe' doctor --json`，Linux 执行 `./dist/cli/dashbear-literature doctor --json`。没有本地二进制时可用 `node dist/cli/main.js doctor --json`。引导优先使用随插件构建且时间不早于脚本的可执行文件，必要时给出编译脚本的绝对调用。缺少产物时 `cli.kind=missing`，不能假设 PATH 同名命令可用。

`guidance.missing` 列出当前程序相对引导缺少的命令，有缺失时退出码为 4。另看 `comparison.status`，它独立于该退出码。比如两份程序同为 0.2.0，`paired.count` 为 38、`system.count` 为 32，`missing` 列出后者缺少的分诊等命令。此时用配套路径替换示例中的命令名，无需改变全局安装。

- `match` 和 `different` 比较命令名与选项签名，`identical` 单独表示二进制摘要一致。签名相同不能保证业务行为一致。
- `missing` 表示未找到 PATH 程序。`unverified` 表示路径或来源无法核实，`failed` 表示探测失败。只查外部程序，不解析交互式别名或函数。不会在当前目录搜索，也不运行来历不明的 PATH 程序。与配套摘要不同的副本仅在固定安装位置且安装回执匹配时调用帮助与版本。

以下示例通过 OpenAlex 在线检索，先把结果规范化，再导出 BibTeX。输出文件应使用尚不存在的文件名。

```sh
dashbear-literature search --source openalex --query "urban heat island" --date-from 2024 --date-to 2026 --limit 10 --out search.json
dashbear-literature normalize --input search.json --out normalized.json
dashbear-literature audit dedupe --input normalized.json
dashbear-literature export --input normalized.json --format bibtex --output papers.bib
```

核对导出的 `inputCount` 与 `outputCount`。如需收录其中一部分，将选中的规范记录存成 `selected.json`，可使用数组或带 `records` 的对象。先用 `dashbear-literature add --root . --input selected.json --dry-run` 预览。确认后去掉 `--dry-run`，只需要书目时添加 `--metadata-only`。

年份范围包含两端，合法年份为 1800 至 2100。也可用 `--date-from=2024 --date-to=2026 --no-compact` 请求完整参考文献数组，具体返回受来源限制。

`search` 还支持 PubMed、arXiv、Crossref 和 Semantic Scholar。用 `citations` 扩展参考文献和施引论文，`resolve` 核对标识，`verify` 核对 PDF 身份。可通过 `dashbear-literature schema search` 查看检索参数，或在具体命令后加 `--help`。

## 普通组和智能组

普通组按 `papers/` 实际目录递归识别，父组包含子组，使用 `--no-children` 只看直接成员。同名子组用完整路径或 ID 指定。新收录论文存入首选组，额外组仅关联。用 `group relocate 目标组 --key KEY --root .` 移动论文。普通组改名或移动会同步调整目录，删组将内容上移一级，遇到同名冲突会停止。以下示例在新的练习库中运行。

```sh
dashbear-literature group create 城市气候 --root .
dashbear-literature group create 实验对照 --root .
dashbear-literature add --root . --title "示例书目" --metadata-only --group 城市气候 --group 实验对照
dashbear-literature library find --root . --group 城市气候 --group 实验对照 --match all
```

add 和 import 的 --group 仅接受已有普通组。显式传 --create-group 才允许创建缺少的组和上级目录。--folder 是首个 --group 的路径别名，也受此开关约束。每条论文先登记目标组再入库，后续绑定失败可能留下显式创建的空组。预览不写组。

```sh
dashbear-literature add --root . --title "传感器评测" --metadata-only --group 城市气候/测量 --create-group
dashbear-literature group add 实验对照 --root . --ungrouped --round 2 --query 传感器
dashbear-literature group add 实验对照 --root . --from keys.json
```

keys.json 是非空 JSON 字符串数组，例如 `["paper-a","paper-b"]`。--key 与文件中的键合并去重，再与未归组、轮次和关键词条件取交集。关键词按键、题名、简介、分诊说明、DOI、作者和关键词匹配。没有选择器、未知键或空匹配均停止。首个普通组可以移动未归组的论文，之后的附加普通组只保存关联，主动搬迁用 group relocate。

多组查询默认取并集，`--match all` 取交集。父组默认包含普通子组，加 `--no-children` 只看本组。`group suggest` 可以根据别名提供建议。只有为普通组配置 `group update 组名 --auto 规则文件 --root .` 后才会自动加入新论文，`--no-auto` 可取消。

要找已明确为核心且还没写 AI 报告的论文，把以下内容存为 `unread.json`。

```json
[{"reading": "core", "hasAiReport": false}]
```

```sh
dashbear-literature group create 待精读 --root . --rule unread.json
dashbear-literature group list --root .
```

智能组每次扫描时重新计算。`reading` 接受与 `--triage` 相同的四个值。还可以使用 `yearFrom`、`recentYears`、`round`、`category`、`keyword`、`hasHumanReport`、`inGroup` 等条件，`inGroup` 填普通组 ID。配置保存在 `literature/groups.json`，上一版保存在 `groups.previous.json`。

## 安装与维护

在**插件源码目录**运行 `npm run setup` 安装或更新依赖、界面和本机 CLI。Windows 上可用 `npm run setup -- --no-shortcuts` 跳过桌面及开始菜单快捷方式。移动插件目录后，重新安装并在 DashBear 中更新挂载路径。

- **指定工作目录或端口**。将路径替换为本机项目目录，例如 `npm run desktop -- --root "../my-project" --port 37632`。
- **自定义配置**。启动器支持 `--config`。若 CLI 也要使用相同的工作目录和外部引用映射，将环境变量 `DASHBEAR_LITERATURE_CONFIG` 指向同一配置文件。
- **找不到命令**。将 Windows 的 `%USERPROFILE%\.local\bin` 或 Linux 的 `~/.local/bin` 加到用户 `PATH` 后重新打开终端。安装依赖后，也可在源码目录用 `npm run lit -- --help`。
- **手动挂载**。先执行 `npm run setup`，再将本插件根目录的绝对路径添加到内核配置的 `plugins.paths`。手动配置只发现已构建的插件。更新插件代码后，若仍显示旧指引，请重启 DashBear 内核。
- **移除命令**。在插件目录运行 `npm run remove:cli`。脚本只会移除由本安装器管理且摘要匹配的命令。移除 DashBear 中的插件路径会保留本机 CLI。

## 命令速查

在下表的命令前加 `dashbear-literature`，末尾加 `--help` 可查看该命令的参数和示例。

| 用途 | 命令 |
| --- | --- |
| 检查环境和引导提及的命令、查看结构化参数 | `doctor`、`schema` |
| 读取导航、指定策略或整套检索指南 | `guide bootstrap`、`guide entry`、`guide academic_search` |
| 关键词检索、引文扩展、标识解析 | `search`、`citations`、`resolve` |
| 规范记录、校验字段、发现重复 | `normalize`、`audit validate`、`audit dedupe` |
| 下载单份文件、核验身份、导出引用 | `download`、`verify`、`export` |
| 扫描实体目录、在线收录、导入本地资料 | `corpus`、`add`、`import` |
| 记录阅读取舍或核对分诊参数 | `library triage KEY --root . --depth core`、`schema library triage` |
| 为散放 PDF 创建独立论文目录 | `library prepare KEY --root . --json`，读取返回的 `directory` |
| 分页列出、筛选、查看单篇 | `library list`、`library find`、`library show` |
| 重连外部原件、刷新索引、检查材料 | `library locate`、`library sync`、`library check` |
| 列出分组、获取分组建议 | `group list`、`group suggest` |
| 新建、改规则、改名、调整父组、删除组 | `group create`、`group update`、`group rename`、`group move`、`group delete` |
| 把论文加入或移出普通组 | `group add`、`group remove` |

## 故障排查与开发

`--json` 输出单行 JSON，`--input -` 从标准输入读取数据，`--out` 将完整结果写入新文件并在终端保留摘要。

| 退出码 | 含义与处理 |
| --- | --- |
| 0 | 命令成功。 |
| 2 | 参数或校验错误。检查命令帮助和输入格式。 |
| 3 | 执行异常。查看错误信息及依赖状态。 |
| 4 | 业务操作有失败项或需核对的条目。查看逐条结果。 |
| 5 | 完整结果写出失败。先检查 `operationSucceeded`，避免重复写入。 |

索引未同步时，运行 `dashbear-literature library sync --root .` 更新 `literature/README.md` 中的索引快照。异常中断后先检查 `literature/.library.lock` 中的进程信息和 `.staging/` 中的文件，确认没有写入任务仍在运行。

在干净的源码目录中分步构建并测试，使用以下命令。

```sh
npm ci
npm run build
npm test
```

构建生成服务端和插件入口 `dist/`、共用界面 `dist-ui/` 以及命令目录 `dist/cli/catalog.json`。如需本机可执行文件，依次运行 `npm run pack:cli` 和 `npm run install:cli`。跨平台打包时用 `DASHBEAR_TARGET_PLATFORM` 和 `DASHBEAR_TARGET_NODE` 指定目标平台及版本匹配的 Node 二进制。浏览器下载引擎另需 Python 和 Playwright，纯 HTTP 下载可用 `--engine http`。
