# 计算机方向调研指南与顶会顶刊列表

> 隶属总包：[学术检索哲学与工具总指南](master-guide.md)（`gent_lit_master_guide`）。
> 适用于计算机体系结构、高性能计算、操作系统与存储、分布式系统、网络安全、软件工程、编程语言及数据库方向的文献调研。神经网络/深度学习主线请同步参考 `gent_lit_dir_neural_networks`，网络协议与通信主线请参考 `gent_lit_dir_netcomm`。

---

## 一、核心顶会与顶刊分层表

计算机学科以**顶级国际会议为首发主阵地**，顶刊常承载长文扩展、系统综述或方法深挖。调研时应先锁定对应子方向的旗舰顶会。

| 细分方向 | 旗舰顶会（优先覆盖） | 核心顶刊 | 关键关注点 |
|---|---|---|---|
| **计算机体系结构与内存系统** | **ISCA**、**MICRO**、**HPCA**、**ASPLOS** | **IEEE TC**、**ACM TACO**、**IEEE Micro**、IEEE CAL（快报） | 微架构创新、内存层次/DDR/HBM/CXL 调度、周期级仿真（gem5/Ramulator/ChampSim）与真实硬件评估 |
| **FPGA 与可重构硬件加速** | **ACM/SIGDA FPGA**、**FCCM**、**FPL**、**FPT**、DAC（系统/加速轨） | **ACM TRETS**、**IEEE TVLSI**、**IEEE TCAS-I** | LUT/BRAM/URAM/DSP 资源开销、时钟频率与吞吐、动态更新能力、片上实测（vs 纯综合估算） |
| **高性能计算与并行计算** | **SC**、**PPoPP**、**ICS**、IPDPS、HPDC | **IEEE TPDS**、ACM TOPC | 可扩展性、访存带宽与通信重叠、GPU/异构加速、实际集群强弱扩展曲线 |
| **操作系统、存储与分布式系统** | **SOSP**、**OSDI**、**FAST**、**EuroSys**、**USENIX ATC** | **ACM TOCS**、**ACM TOS** | 端到端系统原型、尾延迟（P99/P99.9）、崩溃一致性、真实工作负载追踪（Trace） |
| **网络安全与隐私** | **IEEE S&P (Oakland)**、**ACM CCS**、**USENIX Security**、**NDSS** | **IEEE TIFS**、**IEEE TDSC** | 清晰威胁模型（Threat Model）、攻防开销权衡、微架构侧信道/Rowhammer 等硬件安全交叉 |
| **软件工程与编程语言** | **ICSE**、**FSE**、**ASE**、**ISSTA**、**PLDI**、**POPL**、**OOPSLA** | **IEEE TSE**、**ACM TOSEM**、ACM TOPLAS | 真实大型代码库评测、形式化保证或实证有效性威胁（Threats to Validity） |
| **数据库与数据系统** | **SIGMOD**、**VLDB (PVLDB)**、**ICDE** | **ACM TODS**、**VLDB Journal** | 事务吞吐、索引/存储引擎、查询优化、标准基准（TPC-C/TPC-H/YCSB） |

*中文参考（如课题涉及国内进展）*：《计算机学报》《软件学报》《计算机研究与发展》（注意英文库收录不全，需结合 `dashbear-literature resolve` 注册机构分诊与中文库核对）。

---

## 二、首选数据库与检索策略

1. **首选来源组合**：
   - **主发现**：`semanticscholar` + `openalex` + `crossref` 并行（体系结构/系统论文多发在 ACM DL 与 IEEE Xplore，Crossref 与 OpenAlex 覆盖全；Semantic Scholar 便于顺藤摸瓜看引文）。
   - **最新前沿补全**：`arxiv`（`cs.AR`、`cs.OS`、`cs.DC`、`cs.CR`、`cs.SE`、`cs.PL`、`cs.DB`）用于捕捉近 6–18 个月刚录用或刚挂出的最新顶会工作。
2. **检索词扩展习惯**：
   - 同时覆盖全称、常用缩写与硬件/系统术语别名（例如 `DRAM scheduling` / `memory controller` / `FR-FCFS` / `Rowhammer` / `CXL memory`）。
   - 加入代表性仿真器或 benchmark 名称（如 `gem5`、`Ramulator`、`SPEC CPU`、`YCSB`）往往能精准召回同口径基线论文。

---

## 三、时效、引用与质量判断要点

- **先看近 3 年四大/顶会，再补经典开山作**：例如体系结构先扫近 3–5 届 ISCA/MICRO/HPCA/ASPLOS，再通过它们的 Related Work 向后追溯经典奠基论文。
- **不唯引用数过滤新论文**：刚发表 1 年内的顶会论文引用数可能个位数，只要来自旗舰顶会且直击核心问题，优先级高于多年前的高引综述。
- **重视可复现性与 Artifact Evaluation**：优先关注通过顶会 Artifact Evaluated / Available 徽章、提供官方开源代码/仿真补丁与实验配置脚本的论文。
- **警惕仿真/实验口径差异**：对比多篇系统/体系结构论文时，必须核对工作负载集、硬件参数（核心数、缓存大小、内存通道/频率）与对比基线是否一致，不直接把不同配置下的加速比拼表比较。

---

## 四、常见盲区提示

- IEEE Xplore 与 ACM DL 的部分论文在全文下载时易受验证页或超时影响，建议优先查论文的 arXiv / 作者主页 OA 副本，并按需参考 `gent_lit_platform_observations`。
- 交叉领域（如 AI 编译器、AI 加速器、硬件安全）必须跨子包联查（例如同时查阅 `gent_lit_dir_ic` 或 `gent_lit_dir_neural_networks`）。
