import type {
  LiteratureAttention, LiteratureCorpusEntry as Paper, LiteratureReading,
} from "../domain/literature-corpus.js";

export const readingDepths = ["core", "skim", "excluded"] as const;
export const triageValues = ["untriaged", ...readingDepths] as const;

/** 旧记录和无法辨认的决定均保持中性，扫描不修复原文件。 */
export function readDecision(value: unknown): LiteratureReading | undefined {
  if (!value || typeof value !== "object") return;
  const { depth, decidedAt, note, decidedInRun } = value as Partial<LiteratureReading>;
  if (!depth || !readingDepths.includes(depth) || typeof decidedAt !== "string" || !decidedAt.trim()) return;
  return {
    depth, decidedAt,
    ...(typeof note === "string" ? { note } : {}),
    ...(typeof decidedInRun === "string" ? { decidedInRun } : {}),
  };
}

/** 只看本次扫描的事实。外部引用失效应重新定位，不应触发重复下载。 */
export function attention(p: Paper): LiteratureAttention {
  const triage = p.reading?.depth ?? "untriaged";
  const downloadGap = !p.files.pdf && !p.reference;
  return {
    triage,
    corePending: triage === "core" && !p.files.aiReport,
    locatorMissing: (triage === "skim" || triage === "excluded") &&
      !p.summary?.trim() && !p.reading?.note?.trim(),
    qaPending: (!downloadGap || !!p.facts.reviewCandidate) && p.facts.identityStatus !== "verified",
    downloadGap,
  };
}

/** 待分诊与可选人工笔记都不构成异常。 */
export function materialIssues(p: Paper) {
  const a = attention(p);
  return [
    ...(p.materialState === "brokenReference" ? ["reference_unavailable"] : []),
    ...(!p.files.record ? ["record_missing"] : []),
    ...(["corePending", "locatorMissing", "qaPending", "downloadGap"] as const).filter(k => a[k]),
  ];
}
