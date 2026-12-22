import React, { useState, useRef, useEffect } from "react";
import type { Catalog } from "../library/catalog.js";
import type { PluginHostBridge } from "../types/plugin-contract.js";
import type { ingest } from "../library/ingest.js";
import type { suggest } from "../library/groups.js";
import "./library-panel.css";

type Advice = Omit<ReturnType<typeof suggest>, "suggestions"> & {
  suggestions: (ReturnType<typeof suggest>["suggestions"][number] & {
    key: string;
  })[];
};
type Result = Awaited<ReturnType<typeof ingest>>;
type Props = {
  bridge: PluginHostBridge;
  scan: Catalog;
  start: "add" | "groups";
  close: () => void;
  refresh: () => void;
};
function encode(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
const labels: Record<string, string> = {
  failed: "失败",
  added: "已收录",
  reused: "已复用",
  supplemented: "已补正文",
  preview: "预览",
  review: "需核对",
};
const presets: Record<string, object[]> = {
  待精读: [{ reading: "core", hasAiReport: false }],
  待分诊: [{ reading: "untriaged" }],
  背景速览: [{ reading: "skim" }],
  偏题排除: [{ reading: "excluded" }],
  缺托管正文: [{ hasPdf: false }],
  近三年综述: [{ recentYears: 3, category: "survey" }],
};
export function LibraryPanel({ bridge, scan, start, close, refresh }: Props) {
  const scopeId = bridge.scope.scopeId;
  const [tab, setTab] = useState<"online" | "files" | "inbox" | "groups">(
    start === "add" ? "online" : "groups",
  );
  const [files, setFiles] = useState<File[]>([]);
  const [text, setText] = useState("");
  const [round, setRound] = useState("");
  const [mode, setMode] = useState("reference");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<Result>();
  const [groups, setGroups] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [alias, setAlias] = useState("");
  const [rule, setRule] = useState("");
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState("");
  const [checked, setChecked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(60);
  const [advice, setAdvice] = useState<ReturnType<typeof suggest>>();
  const [confirm, setConfirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const active = scan.collections.find((g) => g.id === selected);
  const manual = scan.collections.filter((g) => g.kind === "manual");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const call = <T,>(action: string, payload: object = {}) =>
    bridge.invoke<T>("library." + action, { ...payload, scopeId });
  async function task(fn: () => Promise<void>) {
    setMessage("");
    setBusy("处理中…");
    try {
      await fn();
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy("");
    }
  }
  function pick(list: FileList | null) {
    if (!list) return;
    const supported = Array.from(list).filter((f) =>
      /\.(pdf|jsonl?|ris|bib(tex)?)$/i.test(f.name),
    );
    setFiles(supported);
    setResult(undefined);
    setMessage(
      supported.length === list.length
        ? ""
        : "已跳过 " + (list.length - supported.length) + " 个不支持的文件",
    );
  }
  async function submit(dryRun: boolean) {
    setResult(undefined);
    const payload: Record<string, unknown> = {
      groups,
      dryRun,
      mode,
      ...(round ? { round: Number(round) } : {}),
    };
    let token = "";
    try {
      if (tab === "online")
        payload.items = text
          .trim()
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) =>
            /^https?:/i.test(s)
              ? { url: s }
              : /^(doi:)?10\./i.test(s)
                ? { doi: s }
                : /^\d+$/.test(s)
                  ? { pmid: s }
                  : { arxivId: s },
          );
      if (tab === "inbox") payload.inbox = true;
      if (tab === "files") {
        token = (await call<{ id: string }>("upload.start")).id;
        payload.token = token;
        payload.files = files.map((f) => ({ name: f.name, size: f.size }));
        for (const [index, f] of files.entries()) {
          if (!f.size) throw new Error("空文件 " + f.name);
          for (let offset = 0; offset < f.size; offset += 384 * 1024) {
            setBusy(
              "读取 " + (index + 1) + " / " + files.length + " · " + f.name,
            );
            const chunk = await f
              .slice(offset, offset + 384 * 1024)
              .arrayBuffer();
            await call("upload.chunk", {
              token,
              index,
              name: f.name,
              offset,
              data: encode(new Uint8Array(chunk)),
            });
          }
        }
      }
      setBusy(dryRun ? "核对现有材料…" : "正在收录，请勿重复提交");
      const receipt = await call<Result>("ingest", payload);
      setResult(receipt);
      if (!dryRun) refresh();
    } finally {
      if (token) await call("upload.cancel", { token }).catch(() => {});
    }
  }
  async function edit(action: string) {
    const all = rule === "关键词" ? [{ keyword }] : presets[rule];
    const r = await call<{
      group: { id: string; name: string };
      warnings: string[];
    }>("group", {
      action,
      id: selected,
      name: name.trim() || undefined,
      parent,
      keys: checked,
      ...(action === "create" && rule ? { all } : {}),
      ...(alias
        ? {
            aliases: alias
              .split(/[,，]/)
              .map((x) => x.trim())
              .filter(Boolean),
          }
        : {}),
    });
    setMessage(r.warnings.join(" · ") || "已更新 · " + r.group.name);
    setSelected(action === "delete" ? "" : r.group.id);
    setName("");
    setRule("");
    setAlias("");
    setChecked([]);
    setAdvice(undefined);
    setConfirm(false);
    refresh();
  }
  function toggle(ids: string[], key: string) {
    return ids.includes(key) ? ids.filter((k) => k !== key) : [...ids, key];
  }
  const activeKeys = new Set(active?.keys ?? []);
  const papers = scan.entries.filter(
    (p) =>
      [p.name, p.key, p.summary]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (active?.kind !== "smart" || activeKeys.has(p.key)),
  );
  useEffect(() => setVisible(60), [selected, search]);
  return (
    <dialog
      className="lit-manager"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <div>
          <h2>{start === "add" ? "收录论文" : "管理分组"}</h2>
          <small>{scan.corpusRoot}</small>
        </div>
        <button
          type="button"
          className="db-btn"
          onClick={close}
          disabled={!!busy}
        >
          关闭
        </button>
      </header>
      <fieldset disabled={!!busy}>
        {start === "add" ? (
          <>
            <nav>
              {(
                [
                  ["online", "在线收录"],
                  ["files", "本地文件"],
                  ["inbox", "收件箱"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  className={"db-btn " + (tab === key ? "primary" : "")}
                  onClick={() => {
                    setTab(key);
                    setResult(undefined);
                    setMessage("");
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>
            {tab === "online" && (
              <>
                <label>DOI、arXiv、PMID 或论文链接，每行一篇</label>
                <textarea
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    setResult(undefined);
                  }}
                  placeholder="10.1234/example"
                />
              </>
            )}
            {tab === "files" && (
              <>
                <div
                  className="lit-drop"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    pick(e.dataTransfer.files);
                  }}
                >
                  <strong>
                    {files.length
                      ? "已选择 " + files.length + " 个文件"
                      : "将文件拖放到这里"}
                  </strong>
                  <small>
                    PDF、BibTeX、RIS、JSON / JSONL · 复制进库，保留原件
                  </small>
                  <div>
                    <label className="db-btn">
                      选择文件
                      <input
                        hidden
                        type="file"
                        multiple
                        onChange={(e) => pick(e.target.files)}
                      />
                    </label>
                    <label className="db-btn">
                      选择文件夹
                      <input
                        hidden
                        type="file"
                        multiple
                        ref={(el) => el?.setAttribute("webkitdirectory", "")}
                        onChange={(e) => pick(e.target.files)}
                      />
                    </label>
                  </div>
                </div>
                <small>
                  外部文件只引用不复制时，用 dashbear-literature import --from
                  路径 --mode reference。
                </small>
              </>
            )}
            {tab === "inbox" && (
              <>
                <p>扫描此库的 literature/inbox/，不会移动或删除任何原件。</p>
                <select value={mode} onChange={(e) => setMode(e.target.value)}>
                  <option value="reference">只读引用原件</option>
                  <option value="copy">复制进论文目录</option>
                </select>
              </>
            )}
            <label>加入普通组 · 首选组存放论文，其余组仅关联</label>
            <div className="lit-wrap">
              {manual.map((g) => (
                <label key={g.id}>
                  <input
                    type="checkbox"
                    checked={groups.includes(g.id)}
                    onChange={() => setGroups(toggle(groups, g.id))}
                  />
                  {g.folder ?? g.name}
                </label>
              ))}
              {!manual.length && (
                <small>尚未创建普通组。可先收录，再到「分组」整理。</small>
              )}
            </div>
            <label>
              调研轮次（可选）{" "}
              <input
                type="number"
                min="1"
                max="999"
                value={round}
                placeholder="未指定"
                onChange={(e) => setRound(e.target.value)}
              />
            </label>
            <div className="lit-wrap">
              <button
                className="db-btn"
                disabled={tab === "files" && !files.length}
                onClick={() => void task(() => submit(true))}
              >
                预览查重
              </button>
              <button
                className="db-btn primary"
                disabled={tab === "files" && !files.length}
                onClick={() => void task(() => submit(false))}
              >
                收录到此库
              </button>
            </div>
            {result && (
              <div className="lit-receipt">
                <strong>
                  {result.dryRun ? "预览 · 不写入" : "收录结果"} ·{" "}
                  {result.summary.received} 项
                </strong>
                {result.results.map((r) => (
                  <div key={r.index}>
                    {labels[r.status]} ·{" "}
                    {r.label || ("key" in r ? r.key : r.index + 1)}
                    {"action" in r && r.action && (
                      <span>
                        {" "}
                        ·{" "}
                        {
                          (
                            {
                              create: "新增",
                              reuse: "复用",
                              supplement: "已有书目",
                            } as Record<string, string>
                          )[r.action]
                        }
                      </span>
                    )}
                    {"identity" in r && r.identity && (
                      <span> · {r.identity}</span>
                    )}
                    {"issue" in r && r.issue && <small>{r.issue}</small>}
                    {"gap" in r && r.gap && <small>{r.gap.nextAction}</small>}
                    {result.dryRun &&
                      "suggestions" in r &&
                      r.suggestions?.map((g) => (
                        <button
                          className="db-btn"
                          key={g.id}
                          title={g.reasons.join("、")}
                          onClick={() =>
                            setGroups([...new Set([...groups, g.id])])
                          }
                        >
                          推荐本批加入 {g.name}
                        </button>
                      ))}
                  </div>
                ))}
                {result.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <label>选择分组</label>
            <select
              value={selected}
              onChange={(e) => {
                const id = e.target.value;
                setSelected(id);
                setConfirm(false);
                setChecked([]);
                setName("");
                setParent(
                  scan.collections.find((g) => g.id === id)?.parentId ?? "",
                );
              }}
            >
              <option value="">＋ 创建分组</option>
              {scan.collections.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.kind === "smart" ? "智能 · " : ""}
                  {g.kind === "manual" ? (g.folder ?? g.name) : g.name} (
                  {g.keys.length})
                </option>
              ))}
            </select>
            <div className="lit-wrap">
              <input
                placeholder={active?.name ?? "新分组名称"}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <select
                aria-label="父分组"
                value={parent}
                onChange={(e) => setParent(e.target.value)}
              >
                <option value="">顶层分组</option>
                {manual
                  .filter((g) => g.id !== selected)
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      父组 · {g.folder ?? g.name}
                    </option>
                  ))}
              </select>
            </div>
            {!active ? (
              <>
                <select
                  aria-label="分组规则"
                  value={rule}
                  onChange={(e) => setRule(e.target.value)}
                >
                  <option value="">普通组 · 手动归类</option>
                  {[...Object.keys(presets), "关键词"].map((k) => (
                    <option key={k} value={k}>
                      智能 · {k}
                    </option>
                  ))}
                </select>
                {!rule && (
                  <input
                    placeholder="推荐匹配别名，如 GNN, graph network"
                    value={alias}
                    onChange={(e) => setAlias(e.target.value)}
                  />
                )}
                {rule === "关键词" && (
                  <input
                    placeholder="关键词"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                )}
                <button
                  className="db-btn primary"
                  disabled={!name.trim()}
                  onClick={() => void task(() => edit("create"))}
                >
                  创建分组
                </button>
              </>
            ) : (
              <>
                <div className="lit-wrap">
                  <button
                    className="db-btn"
                    disabled={!name.trim()}
                    onClick={() => void task(() => edit("rename"))}
                  >
                    重命名
                  </button>
                  <button
                    className="db-btn"
                    onClick={() => void task(() => edit("move"))}
                  >
                    更新父组
                  </button>
                  <button
                    className="db-btn"
                    onClick={() =>
                      confirm
                        ? void task(() => edit("delete"))
                        : setConfirm(true)
                    }
                  >
                    {confirm ? "确认删组，内容上移一级" : "删除分组"}
                  </button>
                </div>
                {active.kind === "manual" && (
                  <small>
                    加入时，未分组论文移入此目录，已有目录的论文仅增加关联。移动会更改实际存放位置。移出主组后论文回到
                    papers 根目录。
                  </small>
                )}
                {active.kind === "smart" ? (
                  <small>
                    智能组会按条件更新。{JSON.stringify(active.all)}
                  </small>
                ) : (
                  <div className="lit-wrap">
                    <button
                      className="db-btn primary"
                      disabled={!checked.length}
                      onClick={() => void task(() => edit("add"))}
                    >
                      加入 {checked.length} 篇
                    </button>
                    <button
                      className="db-btn"
                      disabled={!checked.length}
                      onClick={() => void task(() => edit("relocate"))}
                    >
                      移动到此目录
                    </button>
                    <button
                      className="db-btn"
                      disabled={!checked.length}
                      onClick={() => void task(() => edit("remove"))}
                    >
                      移出所选
                    </button>
                    <button
                      className="db-btn"
                      onClick={() =>
                        void task(async () => {
                          const r = await call<Advice>("suggest");
                          setAdvice(r);
                          setChecked(
                            r.suggestions.flatMap((s) =>
                              s.candidates.some((c) => c.id === selected)
                                ? [s.key]
                                : [],
                            ),
                          );
                        })
                      }
                    >
                      选中推荐论文
                    </button>
                  </div>
                )}
                <input
                  placeholder="查找论文"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <div className="lit-pick">
                  {papers.slice(0, visible).map((p) => (
                    <label key={p.key}>
                      {active.kind === "manual" && (
                        <input
                          type="checkbox"
                          checked={checked.includes(p.key)}
                          onChange={() => setChecked(toggle(checked, p.key))}
                        />
                      )}
                      {p.name || p.key}{" "}
                      {activeKeys.has(p.key) && <small>已归组</small>}{" "}
                      {p.group && <small>{p.group}</small>}
                    </label>
                  ))}
                  {papers.length > visible && (
                    <button
                      className="db-btn"
                      onClick={() => setVisible((n) => n + 60)}
                    >
                      显示更多
                    </button>
                  )}
                </div>
              </>
            )}
            <button
              className="db-btn"
              onClick={() =>
                void task(async () =>
                  setAdvice(await call<ReturnType<typeof suggest>>("suggest")),
                )
              }
            >
              从关键词推荐新组
            </button>
            {advice && (
              <div className="lit-wrap">
                {advice.proposals.length === 0 && (
                  <small>暂无新的高频关键词</small>
                )}
                {advice.proposals.map((p) => (
                  <button
                    key={p.name}
                    className="db-btn"
                    onClick={() => {
                      setSelected("");
                      setName(p.name);
                      setParent("");
                      setRule("");
                    }}
                  >
                    {p.name} · {p.count}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </fieldset>
      <footer role="status">
        {busy || message || "移动论文或更改分组目录时，正文和笔记会一起移动。"}
      </footer>
    </dialog>
  );
}
