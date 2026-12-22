# 神经网络方向调研指南与顶会顶刊列表

> 隶属总包：[学术检索哲学与工具总指南](master-guide.md)（`gent_lit_master_guide`）。
> 适用于深度学习、机器学习理论、大语言模型与基础模型、计算机视觉、自然语言处理、多模态学习及 AI Systems 方向的文献调研。

---

## 一、核心顶会与顶刊分层表

神经网络与深度学习是**演进速度最快、时效敏感度最高**的学科：顶级会议决定年度主航道，高质量 arXiv 预印本往往领先正式录用 6–12 个月。

| 细分方向 | 旗舰顶会（优先覆盖） | 核心顶刊 | 关键关注点 |
|---|---|---|---|
| **通用机器学习与深度学习** | **NeurIPS**、**ICML**、**ICLR**（三大顶会） | **JMLR**、**IEEE TPAMI**、**Nature Machine Intelligence**、TMLR | 基础架构创新、优化与泛化理论、Scaling Laws、训练稳定性与理论/实验双重支撑 |
| **计算机视觉与多模态** | **CVPR**、**ICCV**、**ECCV** | **IJCV**、**IEEE TPAMI**、IEEE TIP | 视觉表征、扩散/生成模型、多模态理解与生成、3D/具身智能、标准基准泛化性 |
| **自然语言处理与大模型** | **ACL**、**EMNLP**、**NAACL**、COLM | **TACL**、Computational Linguistics | 预训练与后训练（RLHF/RLVR）、推理与规划、长上下文、Agent、评测与对齐安全 |
| **图神经网络、数据挖掘与推荐** | **KDD**、**WWW (TheWebConf)**、SIGIR、WSDM、AAAI、IJCAI | **IEEE TKDE**、ACM TOIS | 大规模图学习、信息检索、RAG 与工业场景落地 |
| **AI Systems 与高效训练/推理（交叉）** | **MLSys**、**OSDI**、**SOSP**、**ASPLOS**、**MICRO**、**ISCA** | ACM TACO、IEEE TPDS | 算子融合、量化/稀疏/KV Cache 压缩、分布式并行策略、真实 GPU/加速器吞吐与显存开销 |

---

## 二、首选数据库与检索策略

1. **首选来源组合（arXiv 必须纳入首轮！）**：
   - **并行首轮**：`arxiv`（`cs.LG`、`cs.CV`、`cs.CL`、`cs.AI`、`cs.NE`）+ `semanticscholar` + `openalex` + `crossref`。
   - **为什么必须查 arXiv**：大量改变领域格局的基础模型、架构或算法（如 Transformer 变体、新型注意力机制、推理优化方法）往往首先以 arXiv 技术报告或预印本发布，甚至未必投稿传统期刊。
2. **检索词扩展习惯**：
   - 同时覆盖任务名、模型范式与主流技巧别名（如 `KV cache` / `attention sink`、`MoE` / `mixture of experts`、`LoRA` / `parameter-efficient fine-tuning`、`test-time scaling`、`diffusion` / `flow matching`）。
   - 善用经典基准/数据集名称（如 ImageNet、MMLU、GSM8K、SWE-bench、LongBench）召回同任务可比方法。

---

## 三、时效、引用与质量判断要点

- **极高时效权重（近 6–18 个月优先）**：神经网络方向半年即可发生范式迁移。调研时必须明确检查近 1–2 届 NeurIPS/ICML/ICLR/CVPR/ACL 以及近 6–12 个月的 arXiv 高信号新作，**绝不能用高引用门槛过滤近期论文**。
- **保留预印本与顶会录用版的关系**：同一工作常先挂 arXiv `v1`，随后被 ICLR/NeurIPS 录用并更新到 `v2`/`v3`。用 `dashbear-literature audit dedupe` 识别 `possible_duplicates` 与 `arxiv_versions`，优先以最新的顶会 Camera-ready 或最新 arXiv 版本为精读对象。
- **审视实验含金量的四个关键点**：
  1. **消融实验（Ablation Study）**：是否拆解证明了每个新模块的独立贡献，而非靠调参或加大数据量堆出涨点；
  2. **基线公平性**：对比基线是否在相同骨干网络、相同训练 token/算力预算与相同评测模板下测得；
  3. **数据污染与过拟合风险**：在公开排行榜刷分时是否排查了测试集泄漏或过拟合特定 benchmark；
  4. **可复现性**：是否开源官方代码、训练超参、权重与随机种子方差。
- **明确区分同行评审与未评审技术报告**：工业界大模型技术报告（Technical Report）往往信息密度极高，但在证据矩阵中必须标明其属于未同行评审报告，并注意未公开训练数据细节的局限。

---

## 四、常见盲区提示

- OpenReview（ICLR / NeurIPS / TMLR）和 arXiv 的论文大多提供官方开放 PDF，用 `dashbear-literature download` 获取成功率高，且下完后仍须用 `dashbear-literature verify` 确认版本与身份无误。
- 当研究涉及神经网络硬件加速、低比特量化芯片或分布式通信时，务必同步联动查阅 `gent_lit_dir_cs`、`gent_lit_dir_ic` 或 `gent_lit_dir_netcomm`。
