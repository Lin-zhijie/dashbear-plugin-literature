import { useEffect, useMemo, useState } from "react";
import type { PluginHostBridge } from "../types/plugin-contract.js";
import type { LiteratureCorpusEntry } from "../domain/literature-corpus.js";
import type { LiteratureBriefingEntry } from "../core/literature-briefings.js";

// 只保留正在阅读的材料。切换时立即隐藏旧值，刷新时保留正文，迟到的读取不能覆盖保存。
function useMaterial(bridge: PluginHostBridge, key: string | null) {
  const owner = useMemo<{ request?: { version: string | object }; url: string }>(() => ({ url: "" }),
    [bridge, bridge.scope.scopeId, bridge.scope.workspaceRoot, key]);
  const [value, setValue] = useState<{ owner: typeof owner; text: string; failed?: boolean }>();
  useEffect(() => () => {
    delete owner.request;
    if (owner.url) URL.revokeObjectURL(owner.url);
  }, [owner]);
  const current = value?.owner === owner ? value : undefined;
  return { owner, setValue, text: current?.text, failed: !!current?.failed };
}

export function useSelectedText(
  bridge: PluginHostBridge,
  path: string | null,
  entry: LiteratureCorpusEntry | LiteratureBriefingEntry | null,
  drafts: Record<string, string>,
) {
  const { owner, text, setValue, failed } = useMaterial(bridge, path);
  const [edit, setEdit] = useState<{ owner: typeof owner; enabled: boolean }>();
  useEffect(() => {
    if (!path || !entry) return;
    const record = "directory" in entry && path.endsWith("/record.json");
    // 精读、笔记和无版本的旧桥需要在每次新扫描后后台核对。
    const version = "slug" in entry
      ? (entry.updatedAt && entry.bytes != null ? `${entry.updatedAt}:${entry.bytes}` : entry)
      : record ? entry.recordStamp ?? entry : entry;
    if (owner.request?.version === version) return;
    const request = owner.request = { version };
    // 扫描已确认尚未创建的笔记可以直接新建，读取已有笔记失败时不能当成空文档。
    if ("directory" in entry && ((path.endsWith("/report-human.md") && entry.files?.humanReport === false)
        || (path.endsWith("/report-ai.md") && entry.files?.aiReport === false))) {
      setValue({ owner, text: "" });
      return;
    }
    const read = record
      ? bridge.invoke<{ raw: string }>("record.read", { directory: entry.directory }).then(r => r.raw)
      : bridge.fs.readText(path).then(r => r.content);
    void read.then(content => {
      if (owner.request !== request) return;
      setValue(prev => prev?.owner === owner && !prev.failed && prev.text === content ? prev : { owner, text: content });
    }).catch(error => {
      if (owner.request !== request) return;
      delete owner.request;
      setValue(prev => prev?.owner === owner ? prev : { owner, text: "", failed: true });
      bridge.ui.toast(String(error), "error");
    });
  }, [bridge, owner, path, entry, setValue]);

  return {
    content: text ?? "",
    loading: !!path && text === undefined,
    failed,
    editing: edit?.owner === owner ? edit.enabled : !!path && Object.hasOwn(drafts, path),
    setEditing(enabled: boolean) { setEdit({ owner, enabled }); },
    saved(content: string, close = true) {
      if (close) setEdit(prev => prev?.owner === owner ? { owner, enabled: false } : prev);
      delete owner.request;
      setValue(prev => prev?.owner === owner ? { owner, text: content } : prev);
    },
  };
}

export function useExternalPdf(bridge: PluginHostBridge, entry: LiteratureCorpusEntry | null) {
  const scopeId = bridge.scope.scopeId;
  const key = entry?.reference && !entry.files.pdf && entry.materialState !== "brokenReference" ? entry.key : null;
  // 只有扫描实际验证过原件时，才能以摘要作为当前版本。
  const hash = entry?.materialState === "reference" ? entry.materialHash : null;
  const { owner, text, setValue } = useMaterial(bridge, key && JSON.stringify([key, entry?.directory, hash]));
  useEffect(() => {
    if (!key || !entry) return;
    const version = hash || entry;
    if (owner.request?.version === version) return;
    const request = owner.request = { version };
    void bridge.invoke<{ data: string }>("library.reference", { scopeId, key }).then(({ data }) => {
      if (owner.request !== request) return;
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      if (owner.url) URL.revokeObjectURL(owner.url);
      owner.url = url;
      setValue({ owner, text: url });
    }).catch(error => {
      if (owner.request !== request) return;
      delete owner.request;
      if (owner.url) URL.revokeObjectURL(owner.url);
      owner.url = "";
      setValue(undefined);
      bridge.ui.toast(String(error), "error");
    });
  }, [bridge, scopeId, owner, key, entry, hash, setValue]);
  return text ?? null;
}
