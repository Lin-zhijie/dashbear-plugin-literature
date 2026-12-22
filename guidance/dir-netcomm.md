# 网络通信方向调研指南与顶会顶刊列表

> 隶属总包：[学术检索哲学与工具总指南](master-guide.md)（`gent_lit_master_guide`）。
> 适用于计算机网络与系统网络、无线通信与移动计算、信号处理、信息论及光通信方向的文献调研。

---

## 一、核心顶会与顶刊分层表

网络通信方向存在两个评价体系截然不同的主脉——**计算机网络/系统网络派（顶会主导）**与**无线通信/信息论派（顶刊主导）**。调研前必须先辨明课题属于哪一脉，或是否跨两脉交叉。

| 细分方向 | 旗舰顶会 | 核心顶刊 | 关键关注点 |
|---|---|---|---|
| **计算机网络与系统网络（顶会主导）** | **SIGCOMM**、**NSDI**、**MobiCom**、**MobiSys**、**CoNEXT**、**IMC**、**INFOCOM**、SenSys | **IEEE/ACM ToN**、**IEEE TMC** | 真实网络协议栈实现、拥塞控制/路由/RDMA/数据中心网络、现网测量、实测吞吐与尾延迟 |
| **网络硬件、可编程数据面与硬件卸载** | **ANCS**、**HOTI**、**SIGCOMM/NSDI**（硬件数据面）、**FPGA/FPL/FCCM**（交叉） | **IEEE/ACM ToN**、**IEEE TVLSI**、**IEEE TC**、**IEEE Micro** | FPGA/ASIC/TCAM 包分类与查找、SmartNIC/DPU 卸载、线速吞吐（Mpps/Gbps）、规则更新延迟与片上存储效率 |
| **无线通信与移动网络（顶刊主导）** | GLOBECOM、ICC、WCNC、PIMRC（会议多为快报/阶段成果） | **IEEE JSAC**、**IEEE TWC**、**IEEE TCOM**、IEEE TVT、IEEE WCL / CL（快报） | 信道建模、MIMO/RIS/毫米波/太赫兹、资源分配与优化、频谱/能量效率、5G-A/6G 与 3GPP 标准 |
| **信息论与通信信号处理（顶刊主导）** | **ISIT**（信息论旗舰）、**ICASSP**（信号处理旗舰） | **IEEE TIT**（信息论旗舰）、**IEEE TSP**（信号处理旗舰） | 容量界/可达性与逆定理、编译码理论（LDPC/Polar）、估计与检测理论证明 |
| **光通信与物理层前沿** | **OFC**、**ECOC** | **JLT** (Journal of Lightwave Technology)、**JOCN**、Optica | 光纤非线性补偿、相干光传输、光互连与数据中心光交换 |

*中文参考*：《通信学报》《电子学报》《电子与信息学报》《软件学报》（网络方向）；中文 DOI 核验按总包规则走 `dashbear-literature resolve` 的 `doiRA` 分诊。

---

## 二、首选数据库与检索策略

1. **首选来源组合**：
   - **主发现**：`crossref` + `openalex` + `semanticscholar` 并行（覆盖 ACM SIGCOMM/MobiCom 与 IEEE JSAC/TWC/TCOM/ToN/INFOCOM 全部核心文献）。
   - **最新前沿补全**：`arxiv`（`cs.NI` 网络与互联网架构、`cs.IT` / `math.IT` 信息论、`eess.SP` 信号处理）对通信理论与 AI-for-Networking 最新工作覆盖很好。
2. **检索词扩展习惯**：
   - **系统网络与网络硬件词簇**：`RDMA`、`RoCEv2`、`congestion control`、`in-network computing`、`P4`、`programmable switch`、`QUIC`、`datacenter network`、`AI cluster networking`、`FPGA packet classification`、`TCAM`、`ClassBench`、`OpenFlow`、`SmartNIC`、`DPU`、`hardware offload`。
   - **无线通信词簇**：`massive MIMO`、`RIS` / `IRS`、`ISAC`（通信感知一体化）、`semantic communication`、`beamforming`、`NOMA`、`LEO satellite`、`6G`。
   - **标准与协议关联**：必要时关联 IETF RFC、IEEE 802.11ax/be（Wi-Fi 6/7）或 3GPP Release 17/18/19 术语，确认学术方案与工业标准的对应关系。

---

## 三、时效、引用与质量判断要点

- **不要拿一派的标准误评另一派**：
  - 读 **SIGCOMM / NSDI / MobiCom** 时，核心看真实测试床（Testbed）、生产流量/硬件可编程交换机部署与端到端系统开销；
  - 读 **JSAC / TWC / TCOM / TIT** 时，核心看数学建模严谨性、假设合理性（如 CSI 完美 vs 非完美）、理论界紧致度与仿真对比公平性。
- **区分 GLOBECOM/ICC 会议短文与 TWC/TCOM/JSAC 期刊长文**：无线通信领域常见“先发 ICC/GLOBECOM，再扩写成 TWC/TCOM/JSAC”，调研时优先精读推导和仿真更完整的期刊版。
- **关注近 2 年热点交叉**：如面向大模型训练/推理的智算中心网络（Collective Communication / RDMA / 光互连）横跨 SIGCOMM/NSDI 与计算机系统顶会（OSDI/SOSP/ASPLOS），需要与 `gent_lit_dir_cs` 联查。

---

## 四、常见盲区提示

- 通信期刊论文高度集中于 IEEE Xplore，系统网络论文集中于 ACM DL 与 USENIX（USENIX NSDI/ATC 论文多为官方免费开放 PDF，可直接下载）；下载策略参考 `gent_lit_platform_observations`。
- 无线通信仿真论文中常存在“理想信道估计/忽略信令开销”的简化假设，汇总对比时必须把各工作的假设条件单列出来。
