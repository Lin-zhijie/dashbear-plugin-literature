# 文献台插件内置经验种子（v3）

## 内容

本目录存放文献台插件由插件自身打包维护的两个类别共 9 条内置经验种子（`builtin: true`）：

- **`literature_workflow`（`fcat_literature_workflow`，文献任务流程 Playbook）**：2 条端到端任务 Playbook（文献调研 → 核心精读 → 立项选题、单篇与批量论文精读）。
- **`academic_search`（`fcat_academic_search`，学术检索、精读与简报方法）**：7 条方法与参考条目（1 份总包 + 4 个核心学科方向顶会顶刊子包 + 1 份带日期平台下载观测子包 + 1 份语料落盘与阅读产物写作指南）。

内置种子作为出厂默认值随插件打包；用户可在桌面管理台（嵌入模式）或文献台独立模式中对任意内置条目或入口哲学进行覆盖编辑、停用、新增自定义条目，并可随时一键恢复出厂默认。用户覆写数据持久化于本机 `~/.dashbear/guidance-overrides/literature.json`（双模共享同一份定制）。

## 一级资产

| 资产 | 类别 | 条目 ID | 角色 | 用途 |
|---|---|---|---|---|
| [workflow-literature-survey.md](workflow-literature-survey.md) | `literature_workflow` | `gent_lit_wf_survey` | 流程 Playbook | 《文献调研 → 核心精读 → 立项选题 Playbook》：5 步端到端文献调研、多轮引文补库、精读与立项选题约束及 3 问自查。 |
| [workflow-paper-deep-read.md](workflow-paper-deep-read.md) | `literature_workflow` | `gent_lit_wf_deep_read` | 流程 Playbook | 《单篇与批量论文精读 Playbook》：`library prepare` 规范目录、版本核验、同一输入机制走查、单一 `report-ai.md` 落盘与批量防套话替换题名抽核。 |
| [master-guide.md](master-guide.md) | `academic_search` | `gent_lit_master_guide` | 总包 | 《学术检索哲学与工具总指南》：五大调研哲学、文献工具全景组合、7 条工程红线与多轮收敛协议。 |
| [dir-cs.md](dir-cs.md) | `academic_search` | `gent_lit_dir_cs` | 方向子包 | 《计算机方向调研指南与顶会顶刊列表》：体系结构、系统、安全、软工、数据库顶会顶刊与选源要点。 |
| [dir-ic.md](dir-ic.md) | `academic_search` | `gent_lit_dir_ic` | 方向子包 | 《集成电路方向调研指南与顶会顶刊列表》：ISSCC/JSSC/VLSI/DAC/ICCAD/TCAD/IEDM 等顶会顶刊与流片/FoM 关注点。 |
| [dir-netcomm.md](dir-netcomm.md) | `academic_search` | `gent_lit_dir_netcomm` | 方向子包 | 《网络通信方向调研指南与顶会顶刊列表》：系统网络派与通信理论派顶会顶刊、选源与标准演进背景。 |
| [dir-neural-networks.md](dir-neural-networks.md) | `academic_search` | `gent_lit_dir_neural_networks` | 方向子包 | 《神经网络方向调研指南与顶会顶刊列表》：NeurIPS/ICML/ICLR/CVPR/ACL/TPAMI/MLSys 顶会顶刊与高时效预印本/复现要点。 |
| [platform-observations.md](platform-observations.md) | `academic_search` | `gent_lit_platform_observations` | 时效子包 | 《出版平台全文下载样本观测表（带观测日期）》：主流出版平台样本下载实测基线与失效条件。 |
| [corpus-practice.md](corpus-practice.md) | `academic_search` | `gent_lit_corpus_practice` | 落盘规范 | 《论文语料落盘与阅读产物写作指南》：论文目录结构、轮次溯源、单一 `report-ai.md` 质量红线与 `report-human.md` 只读边界。 |
