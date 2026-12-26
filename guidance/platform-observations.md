# 出版平台全文下载样本观测表（带观测日期）

> 隶属总包：[学术检索哲学与工具总指南](master-guide.md)（`gent_lit_master_guide`）。
> 本条目专用于记录**会随时间过期的出版平台下载实测状态**，与稳定的调研哲学分离维护。

---

## 一、使用判据

- **样本观测 ≠ 全站支持率**：本表仅反映截至 `observedAt` 日期在特定样本与网络条件下的实测情况，严禁当作永久结论。
- **被验证拦截 ≠ 机构没有订阅**：触发 Cloudflare / hCaptcha / HTTP 403 / WAF 202 只说明静默自动化访问受阻，不能推断学校或机构无全文权限。
- **下载成功（HTTP 200 合法 PDF）≠ 目标论文**：DOI 或落地页 `arnumber` 若有误，出版商仍会返回另一篇合法 PDF（2026-12-10 实测中曾出现目标 INFOCOM 2005 论文返回同会另一篇 IPStash PDF 的真实案例）。下载时建议传入 `expect` 或下载后立即执行 `dashbear-literature verify` 做身份核验。
- **收到 `VerificationRequired` 立即停手**：不重试刷、不换 IP、不绕过验证码；优先查看返回的合法 OA 替代线索（arXiv / PMC / OpenReview / 作者主页 / OpenAlex `best_oa_location`），或交由用户在可见浏览器中下载。
- **禁止未实测先验判“付费墙”**：本机校园网/机构 IP 订阅通过默认 `useSystemProxy=false` 合法生效。凡 IEEE Xplore（`10.1109/*`）、Springer、中文核心等高概率可直取出版商的 `core`/重点论文，必须先执行 `dashbear-literature add`（或 `download`）实测并留下 `evidence.manifest`，严禁未尝试直接标注“付费墙跳过”。
- **校园网与代理切换**：`dashbear-literature download` 默认 `useSystemProxy=false`（直连底层网络，避免本机代理干扰校园网 IP 认证）；若处于校外且访问海外主页/存档站出现 DNS 或超时失败，可按需开启 `useSystemProxy=true`。

---

## 二、截至 2026-12-10 的样本观测基线

| 出版平台 | 样本观测情况 | 已观测主要限制与适配说明 |
|---|---|---|
| arXiv / USENIX / ACL Anthology / PMLR | 高稳定直连可用 | 优先作为合法开放获取渠道 |
| IEEE Xplore | 2026-12-26 校园网直连实测 ToN / INFOCOM / ICNP / ICC / SECON / IPCCC 等多批样本稳定成功 | 已内置 `/document/<arnumber>` → `stampPDF/getPDF.jsp?tp=&arnumber=<arnumber>` 直取快路径（仅用 `GET`，CloudFront 对 `HEAD` 返回 `418`），自动规避落地页 WAF 202 与慢速冷启浏览器；**禁止未实测即标付费墙跳过，必须校验 DOI/标题/作者** |
| Springer Link / Nature | 机构 IP 下多项样本成功 | 已内置逐跳 Cookie Jar 处理跳转订阅认证；仍依赖机构权限与站点状态 |
| MDPI | 多轮复测稳定可用 | 不保证所有文章与网络条件可用 |
| 仁和汇智 / 玛格泰克中文核心期刊群（如 JEIT 等） | 2026-12 适配后可直取原版 PDF | 已内置 `downloadpdf(id)` → `exportPdf` POST 适配；部分站点仍有安全验证页 |
| PMC（PubMed Central） | 网页可能触发 reCAPTCHA / WAF | 已内置 NCBI 官方 `idconv` 解析原始 OA 出版商 DOI 的合规回退 |
| IOP Publishing | 部分可用 | 部分 PDF 请求触发 Radware Bot Manager / hCaptcha |
| ACM Digital Library | 所测样本均被拦截 | Cloudflare HTTP 403；优先检查论文的 arXiv / 作者主页 / 机构仓储 OA 副本 |
| Elsevier / ScienceDirect | 常规访问多被 Cloudflare 拦截 | 若具备官方 TDM 权限并配置 `ELSEVIER_API_KEY`，可走官方 API 获取 |
| Wiley / APS / AIP / ACS / SIAM | 所测样本多被拦截 | Cloudflare / HTTP 403，需走合法 OA 副本或人工浏览器下载 |

---

## 三、来源、观测日期与失效条件

- **历史基线**：2026-11-16 初始 12 平台基线；2026-12-09/10 跨出版商实测基准（37 篇样本）与 FPGA 包分类全链路实测（27 篇样本）更新；2026-12-26 校园网 IEEE Xplore 直取 `stampPDF/getPDF.jsp` 复测更新。
- **观测日期**：`observedAt: 2026-12-26`。
- **失效与复测条件**：机构网络环境变化、出版商反爬策略升级、浏览器内核或下载器策略变更，或实测结果与本表持续偏离时，应抽样复测并更新本仓库种子文件。
