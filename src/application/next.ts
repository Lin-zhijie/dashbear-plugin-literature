import { cliPrefix } from "../cli/prefix.js";
import type { ErrorCategory } from "../domain/literature-gap.js";
import type { LiteratureCorpusEntry as Paper } from "../domain/literature-corpus.js";
import { attention } from "../core/attention.js";

// 参数来自工作区路径。命令只列出候选，不替读者选择深度或修改记录。
export function quote(value: string) {
  return "'" + value.replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";
}

/** 按分页前命中集统计，零项整段省略，避免大库把所有 key 注入下一轮。 */
export function readingNext(entries: readonly Paper[], root: string, scope: string[] = []) {
  const filters = {
    untriaged: "--triage untriaged",
    corePending: "--core-pending",
    qaPending: "--qa-pending",
  };
  type Field = keyof typeof filters;
  const next: Partial<Record<Field, { count: number; keys: string[]; command: string }>> = {};
  const fields = Object.keys(filters) as Field[];
  const prefix = [cliPrefix, "library list --root", quote(root), ...scope].join(" ");
  for (const paper of entries) {
    const a = attention(paper);
    for (const field of fields) {
      const pending = field === "untriaged" ? a.triage === field : a[field];
      if (!pending) continue;
      // 已经带有该筛选项时不重复传参，保证提示命令可直接复用。
      const item = next[field] ??= {
        count: 0, keys: [],
        command: [prefix, ...(scope.includes(filters[field]) ? [] : [filters[field]]), "--json"].join(" "),
      };
      if (++item.count <= 20) item.keys.push(paper.key);
    }
  }
  return Object.keys(next).length ? { next } : {};
}

/** 单源失败和引文部分失败均保留提示；真正的零命中无需换源。 */
export function sourceNext(outcomes: { outcome: string; errorCategory?: ErrorCategory | null }[]) {
  if (outcomes.some(o => o.errorCategory === "daily_budget_exhausted"))
    return { next: "当日配额耗尽，请换源并用 --out evidence.json 留证，等待配额重置后再重试原来源。" };
  return outcomes.some(o => ["rate_limited", "timeout", "unavailable"].includes(o.outcome))
    ? { next: "来源受限或不可用，请换源检索（search --source openalex 或 crossref），用 --out evidence.json 留证。不可据此判为零命中。" }
    : {};
}
