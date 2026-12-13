# 学术检索内置经验种子（v2）

## 内容

本目录存放文献台插件在 `academic_search` 类别下由插件自身打包维护的 6 条**只读内置经验**（`builtin: true`，`source: "builtin"`）：1 份总包 + 4 个核心方向顶会顶刊子包 + 1 份带日期平台下载观测子包。

与内核内置经验（如 `gent_work_philosophy`）遵循同一“单一真值”机制：内核每次启动核对并同步正文与元数据，管理台只展示、不提供编辑入口（写入返回 `GUIDANCE_BUILTIN_READONLY`）；要修订内容直接修改本目录种子并重启内核生效。

## 一级资产

| 资产 | 条目 ID | 角色 | 用途 |
|---|---|---|---|
| [master-guide.md](master-guide.md) | `gent_lit_master_guide` | 总包 | 《学术检索哲学与工具总指南》：五大调研哲学、7 个文献 MCP 工具全景组合、7 条工程红线与子包路由表。 |
| [dir-cs.md](dir-cs.md) | `gent_lit_dir_cs` | 方向子包 | 《计算机方向调研指南与顶会顶刊列表》：体系结构、系统、安全、软工、数据库顶会顶刊与选源要点。 |
| [dir-ic.md](dir-ic.md) | `gent_lit_dir_ic` | 方向子包 | 《集成电路方向调研指南与顶会顶刊列表》：ISSCC/JSSC/VLSI/DAC/ICCAD/TCAD/IEDM 等顶会顶刊与流片/FoM 关注点。 |
| [dir-netcomm.md](dir-netcomm.md) | `gent_lit_dir_netcomm` | 方向子包 | 《网络通信方向调研指南与顶会顶刊列表》：系统网络派与通信理论派顶会顶刊、选源与标准演进背景。 |
| [dir-neural-networks.md](dir-neural-networks.md) | `gent_lit_dir_neural_networks` | 方向子包 | 《神经网络方向调研指南与顶会顶刊列表》：NeurIPS/ICML/ICLR/CVPR/ACL/TPAMI/MLSys 顶会顶刊与高时效预印本/复现要点。 |
| [platform-observations.md](platform-observations.md) | `gent_lit_platform_observations` | 时效子包 | 《出版平台全文下载样本观测表（带观测日期）》：截至 2026-11-16 的 12 平台下载实测基线与失效条件。 |
