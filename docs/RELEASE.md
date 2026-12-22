# 文献台预编译版

安装 Node.js 24，或使用 Node.js 22.12 及以上版本。在 DashBear 安装时勾选「文献台」，宿主会验证发行包，再挂载插件。发布包已包含运行依赖、离线 PDF 资源和命令行工具。安装无需克隆仓库、运行 npm 或下载依赖。

在支持专家会话的 DashBear 中，文献专家默认直接读写本课题的 `literature/`。会话私有目录可放临时材料，关联 Run 后还可在其中保留过程证据。会话命令可省略 `--root`。

## 独立使用

从可信来源获取发行包，对照发行目录核对 SHA-256，解压至独立程序目录。在该目录执行以下命令，把路径替换为包含文献库的课题目录。

    node scripts/setup.mjs
    node dist/standalone/cli.js --root "<课题目录>" --open

服务默认仅监听本机的 37631 端口。可用 --port 选择其他端口。按 Ctrl+C 停止服务。课题中的 literature/ 保存文献和阅读材料，请将课题放在安装目录外。

## 命令与维护

安装程序在用户主目录的 .local/bin 中添加 dashbear-literature 启动脚本，保留既有同名命令和本地修改。它不会修改 PATH。若终端无法找到命令或已有同名命令，直接在程序目录执行以下命令。

    node dist/cli/main.js --help
    node dist/cli/main.js guide bootstrap --json

迁移程序后可重新运行 node scripts/install-cli.mjs 更新本安装器维护的启动脚本。要仅核验程序和命令表，执行 node scripts/setup.mjs --embedded --no-shortcuts。doctor 只自动比对已认证的原生程序，遇到启动脚本可能返回 unverified。需要核对版本时可直接执行 node dist/cli/main.js --version。

检索与访问论文来源需要网络。浏览器辅助下载另需 Python、Playwright 和 Chromium。这些组件按需配置，普通 HTTP 下载和本地文献管理无需它们。

## 组件

共享文档组件版本见 dist-ui/document-kit.json。第三方许可信息见发行包中的 THIRD_PARTY_NOTICES.md 和随包的许可文本。
