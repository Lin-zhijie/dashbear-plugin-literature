import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import React, { useState } from "react";
import type { PluginHostBridge } from "../types/plugin-contract.js";
import type { Catalog } from "../library/catalog.js";

type SidebarProps = {
  scan: Catalog;
  chosen: string[];
  choose: (ids: string[]) => void;
  matchAll: boolean;
  setMatchAll: (value: boolean) => void;
  manage: () => void;
  close: () => void;
};

export function GroupSidebar({
  scan,
  chosen,
  choose,
  matchAll,
  setMatchAll,
  manage,
  close,
}: SidebarProps) {
  const [folded, setFolded] = useState<string[]>([]);
  const [multi, setMulti] = useState(false);
  const children = new Map<string, Catalog["collections"]>();
  for (const g of scan.collections) {
    const id = g.parentId ?? "";
    if (!children.has(id)) children.set(id, []);
    children.get(id)!.push(g);
  }
  function row(
    id: string,
    label: string,
    count: number,
    depth = 0,
    title = label,
  ) {
    const branch = children.get(id);
    const open = !folded.includes(id);
    const active = id ? chosen.includes(id) : !chosen.length;
    const select = () =>
      choose(
        !id
          ? []
          : !multi
            ? [id]
            : active
              ? chosen.filter((k) => k !== id)
              : [...chosen, id],
      );
    return (
      <React.Fragment key={id}>
        <div
          className={"lit-tree-row" + (active ? " active" : "")}
          style={{ paddingLeft: 6 + Math.min(depth, 8) * 14 }}
        >
          {branch && id ? (
            <button
              className="lit-disclose"
              aria-label={(open ? "折叠" : "展开") + label}
              aria-expanded={open}
              onClick={() =>
                setFolded(
                  open ? [...folded, id] : folded.filter((k) => k !== id),
                )
              }
            >
              <span className="db-chevron" aria-hidden="true" />
            </button>
          ) : (
            <span className="lit-disclose" />
          )}
          {multi && id && (
            <input
              type="checkbox"
              aria-label={"选择组 " + label}
              checked={active}
              onChange={select}
            />
          )}
          <button
            className="lit-tree-link"
            title={title}
            aria-pressed={active}
            onClick={select}
          >
            <span>{label}</span>
            <small>{count}</small>
          </button>
        </div>
        {id &&
          open &&
          branch?.map((g) =>
            row(
              g.id,
              g.kind === "smart" ? "◇ " + g.name : g.name,
              g.keys.length,
              depth + 1,
              g.kind === "manual" ? g.folder : g.name,
            ),
          )}
      </React.Fragment>
    );
  }
  return (
    <aside className="lit-tree" aria-label="分组导航">
      <SideRailHandle />
      <div className="lit-tree-head">
        <strong>分组</strong>
        <button
          className="db-btn sm"
          aria-pressed={multi}
          onClick={() => setMulti(!multi)}
        >
          {multi ? "完成" : "多选"}
        </button>
        <button className="db-btn sm" aria-label="收起分组栏" onClick={close}>
          ›
        </button>
      </div>
      {(multi || chosen.length > 1) && (
        <label className="lit-tree-all">
          <input
            type="checkbox"
            checked={matchAll}
            onChange={(e) => setMatchAll(e.target.checked)}
          />
          同时命中所选组
        </label>
      )}
      <div className="lit-tree-scroll">
        {row("", "全部论文", scan.entries.length)}
        {row("ungrouped", "未分组", scan.ungrouped.length)}
        <div className="lit-tree-rule" />
        {children
          .get("")
          ?.map((g) =>
            row(
              g.id,
              g.kind === "smart" ? "◇ " + g.name : g.name,
              g.keys.length,
            ),
          )}
      </div>
      <button className="db-btn" onClick={manage}>
        管理分组
      </button>
    </aside>
  );
}

type ExportProps = {
  bridge: PluginHostBridge;
  keys: string[];
  clear: () => void;
  selectAll: () => void;
  total: number;
};

export function ExportControls({
  bridge,
  keys,
  clear,
  selectAll,
  total,
}: ExportProps) {
  const [format, setFormat] = useState("bibtex");
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const result = await bridge.invoke<{
        content: string;
        filename: string;
        incomplete: number;
        count: number;
      }>("library.export", { scopeId: bridge.scope.scopeId, keys, format });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([result.content], { type: "text/plain;charset=utf-8" }),
      );
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      bridge.ui.toast(
        "已生成 " +
          result.count +
          " 条参考文献" +
          (result.incomplete
            ? "，其中 " + result.incomplete + " 条书目信息不全，请核对"
            : ""),
        "success",
      );
    } catch (error) {
      bridge.ui.toast(String(error), "error");
    } finally {
      setBusy(false);
    }
  }
  // 没有勾选时不占一整行：只留一个轻入口，勾选后才展开已选数量、格式与导出。
  if (!keys.length) {
    return (
      <div className="lit-export">
        <button
          className="db-btn sm"
          title="先在列表中勾选要导出的论文"
          onClick={() => bridge.ui.toast("请先在列表中勾选要导出的论文", "info")}
        >
          导出参考文献
        </button>
      </div>
    );
  }
  return (
    <div className="lit-export">
      <span>已选 {keys.length} 篇</span>
      {total > 0 && (
        <button className="db-btn sm" onClick={selectAll}>
          全选筛选结果 ({total})
        </button>
      )}
      <button className="db-btn sm" onClick={clear}>
        清空
      </button>
      <select
        className="db-select"
        aria-label="参考文献格式"
        value={format}
        onChange={(e) => setFormat(e.target.value)}
      >
        <optgroup label="文献管理文件">
          <option value="bibtex">BibTeX (.bib)</option>
          <option value="ris">RIS (.ris)</option>
          <option value="enw">EndNote (.enw)</option>
          <option value="nbib">PubMed (.nbib)</option>
        </optgroup>
        <optgroup label="纯文本 · 简版">
          <option value="gb7714">GB/T 7714 (.txt)</option>
          <option value="apa">APA (.txt)</option>
          <option value="ieee">IEEE (.txt)</option>
        </optgroup>
      </select>
      <button
        className="db-btn sm primary"
        disabled={busy}
        onClick={() => void download()}
      >
        {busy ? "生成中…" : "导出参考文献"}
      </button>
    </div>
  );
}
