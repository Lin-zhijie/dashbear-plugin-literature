# 集成电路方向调研指南与顶会顶刊列表

> 隶属总包：[学术检索哲学与工具总指南](master-guide.md)（`gent_lit_master_guide`）。
> 适用于固态电路与芯片设计、EDA 与设计自动化、半导体器件与工艺、新型存储器及 AI/存算一体芯片方向的文献调研。

---

## 一、核心顶会与顶刊分层表

集成电路（IC）领域同时看重**旗舰国际会议（看最新流片与工艺突破）**与**权威 IEEE 旗舰期刊（看完整电路分析与系统实测）**，工程实测壁垒极高。

| 细分方向 | 旗舰顶会（优先覆盖） | 核心顶刊 | 关键关注点 |
|---|---|---|---|
| **固态电路与模拟/数字/射频芯片设计** | **ISSCC**（集成电路“奥林匹克”）、**VLSI Symposium (Circuits)**、**CICC**、ESSERC (原 ESSCIRC)、A-SSCC、RFIC | **IEEE JSSC**（核心旗舰）、IEEE TCAS-I、IEEE TVLSI、IEEE TMTT（射频/微波）、IEEE SSCL（快报） | **流片实测（Silicon-proven）**、工艺节点（nm）、能效（TOPS/W、pJ/op、fJ/conv-step）、面积（mm²）与关键 FoM |
| **EDA 与设计自动化** | **DAC**、**ICCAD**、**DATE**、ASP-DAC、ISPD | **IEEE TCAD**（核心旗舰）、ACM TODAES | 布局布线、逻辑综合、时序/功耗建模、高层次综合（HLS）、形式验证与开源/工业 benchmark 规模 |
| **半导体器件、工艺与新型存储** | **IEDM**（器件旗舰）、**VLSI Symposium (Technology)**、IRPS（可靠性） | **IEEE TED**、**IEEE EDL**、Nature Electronics | 先进制程（FinFET/GAA/CFET）、RRAM/MRAM/PCM/FeFET 等新型存储、耐久性/保持力与器件良率 |
| **AI 芯片、存内计算（CIM）与芯片体系交叉** | **ISSCC** + **VLSI** + **ISCA** / **MICRO** / **HPCA** / **DAC** | **IEEE JSSC** + **IEEE TCAD** + **IEEE TC** | 兼顾电路级能效实测与体系结构级端到端模型精度/吞吐（不能只看单宏 Macro 峰值算力） |

*中文参考*：《微电子学与计算机》《半导体学报》《电子学报》《集成电路应用》等（中文文献需结合 `dashbear-literature resolve` 的 `doiRA` 分诊，不因 Crossref 缺失判不存在）。

---

## 二、首选数据库与检索策略

1. **首选来源组合（核心警告：绝不能只搜 arXiv！）**：
   - IC/电路设计论文（尤其是 ISSCC、VLSI、JSSC、IEDM）**在 arXiv 上的覆盖率极低**；只搜 arXiv 会漏掉绝大多数核心芯片实测工作。
   - 必须以 **`crossref` + `openalex` + `semanticscholar`** 为主发现渠道（覆盖 IEEE Xplore / ACM DL 全部书目），再按需用 `arxiv`（`eess.SY`、`cs.AR`）补充少量 AI 芯片/EDA 预印本。
2. **检索词扩展习惯**：
   - 必须同时包含电路模块缩写与全称（如 `CIM` / `computing-in-memory` / `in-memory computing`、`SRAM` / `RRAM`、`ADC`、`PLL`、`SerDes`、`NoC`、`chiplet`）。
   - 善用工艺与指标词辅助定位同类工作（如 `28nm`、`7nm`、`silicon-proven`、`macro`、`accelerator`、`physical design`）。

---

## 三、时效、引用与质量判断要点

- **严格区分“流片实测”与“纯仿真”**：调研芯片设计论文时，必须标明每篇工作是真实流片测量（Measured Silicon）、FPGA 原型，还是仅停留在 SPICE / 行为级仿真。ISSCC/VLSI/JSSC 的流片实测数据可信度远高于纯仿真估算。
- **跨工艺与口径对齐**：不同工艺节点（如 65nm vs 28nm vs 5nm）、不同位宽（INT4/INT8/FP16）以及 Macro 级能效 vs 整芯（System-level）能效不能直接裸比，调研汇总表必须列出工艺、电压、精度与测量范围。
- **关注 ISSCC → JSSC 的扩展关系**：大量 ISSCC 会议短文会在次年扩展为 JSSC 长文，去重与阅读时应识别两者的版本/扩展关系，优先精读细节更完整的 JSSC 版本。
- **EDA 方向关注工业约束**：不仅看算法理论复杂度，还要看是否在真实规模网表（如 ISPD / ICCAD Contest 基准）上验证了运行时长、线长、时序收敛与 DRC 违例。

---

## 四、常见盲区提示

- IC 论文高度集中于 IEEE Xplore，直接下载 PDF 时可能受机构权限或超时影响；下载策略与实测预期请结合 `gent_lit_platform_observations`。
- 专利与工业界白皮书（Hot Chips、公司技术博客）在芯片架构演进中常有重要信息，但调研报告中必须与同行评审论文明确区分。
