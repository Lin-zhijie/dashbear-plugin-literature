# 文献台命令行指南

[返回首页](../README.md) · [查询待下载论文](#查询待下载论文) · [导入与迁移](#导入与迁移) · [安装与维护](#安装与维护)

## 选择文献库

在研究项目根目录打开终端。以下示例中的 `--root .` 表示使用当前目录下的 `literature/`。如果已经进入 `literature/`，把 `--root .` 换成 `--library .`。省略两者时，CLI 读取独立版配置中选中的工作目录。切换课题时建议显式指定路径。

```sh
dashbear-literature doctor --json
dashbear-literature library list --root .
dashbear-literature library list --help
```

想让本机 AI 了解文献库约定，可以让它运行 `dashbear-literature guide bootstrap --json`。在 DashBear 内也可以通过 `literature_get_guidance` 读取指引。检索、收录和查库使用本机命令，独立版无需配置 MCP。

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
| `reviewCandidate` | 待核对的候选文件位置。应先比对原文，避免重复下载。 |
| `nextOffset` | 默认每页 20 条。将该值传给 `--offset` 获取下一页，返回 `null` 时结束。清单发生变化后从第一页重新查。 |

要补全文，可用原标识再次调用 `add`，或导入已取得的 PDF。文献台按文件现状判断待下载状态。目录内已有 `paper.pdf` 或已登记外部引用的条目会移出清单。文件存在与身份核验是两项独立信息。

```sh
dashbear-literature add --root . --arxiv-id 1706.03762 --engine http
dashbear-literature library check --root . --hash
```

遇到访问验证时，请通过来源网站完成授权访问。需要查明原因时，用 `dashbear-literature library show KEY --root .` 查看记录，将 `KEY` 替换为论文键。底层 `download` 命令需要指定 `--output`，不会自动登记书目。

## 下载环境与代理

`add` 默认使用 `--engine auto`。下载浏览器引擎依赖 Python、Playwright 和 Chromium，在文献台能调用的 Python 环境中安装。纯 HTTP 下载可直接用 `--engine http`。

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

## 检索、筛选与导出

以下示例通过 OpenAlex 在线检索，先把结果规范化，再导出 BibTeX。输出文件应使用尚不存在的文件名。

```sh
dashbear-literature search --source openalex --query "urban heat island" --limit 10 --out search.json
dashbear-literature normalize --input search.json --out normalized.json
dashbear-literature audit dedupe --input normalized.json
dashbear-literature export --input normalized.json --format bibtex --output papers.bib
```

核对导出的 `inputCount` 与 `outputCount`。如需收录其中一部分，将选中的规范记录存成 `selected.json`，可使用数组或带 `records` 的对象。先用 `dashbear-literature add --root . --input selected.json --dry-run` 预览。确认后去掉 `--dry-run`，只需要书目时添加 `--metadata-only`。

`search` 还支持 PubMed、arXiv、Crossref 和 Semantic Scholar。用 `citations` 扩展参考文献和施引论文，`resolve` 核对标识，`verify` 核对 PDF 身份。可通过 `dashbear-literature schema search` 查看检索参数，或在具体命令后加 `--help`。

## 普通组和智能组

普通组按 `papers/` 实际目录递归识别，父组包含子组，使用 `--no-children` 只看直接成员。同名子组用完整路径或 ID 指定。新收录论文存入首选组，额外组仅关联。用 `group relocate 目标组 --key KEY --root .` 移动论文。普通组改名或移动会同步调整目录，删组将内容上移一级，遇到同名冲突会停止。以下示例在新的练习库中运行。

```sh
dashbear-literature group create 城市气候 --root .
dashbear-literature group create 实验对照 --root .
dashbear-literature add --root . --title "示例书目" --metadata-only --group 城市气候 --group 实验对照
dashbear-literature library find --root . --group 城市气候 --group 实验对照 --match all
```

多组查询默认取并集，`--match all` 取交集。父组默认包含普通子组，加 `--no-children` 只看本组。`group suggest` 可以根据别名提供建议。只有为普通组配置 `group update 组名 --auto 规则文件 --root .` 后才会自动加入新论文，`--no-auto` 可取消。

要找已有本地 PDF、身份核验通过且还没写 AI 报告的论文，把以下内容存为 `unread.json`。

```json
[{"hasPdf": true, "identity": "verified", "hasAiReport": false}]
```

```sh
dashbear-literature group create 待精读 --root . --rule unread.json
dashbear-literature group list --root .
```

智能组每次扫描时重新计算。还可以使用 `yearFrom`、`recentYears`、`round`、`category`、`keyword`、`hasHumanReport`、`inGroup` 等条件，`inGroup` 填普通组 ID。配置保存在 `literature/groups.json`，上一版保存在 `groups.previous.json`。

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
| 检查环境、查看结构化参数 | `doctor`、`schema` |
| 读取导航、指定策略或整套检索指南 | `guide bootstrap`、`guide entry`、`guide academic_search` |
| 关键词检索、引文扩展、标识解析 | `search`、`citations`、`resolve` |
| 规范记录、校验字段、发现重复 | `normalize`、`audit validate`、`audit dedupe` |
| 下载单份文件、核验身份、导出引用 | `download`、`verify`、`export` |
| 扫描实体目录、在线收录、导入本地资料 | `corpus`、`add`、`import` |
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
