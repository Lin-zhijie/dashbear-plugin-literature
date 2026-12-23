import test from "node:test";
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useExternalPdf, useSelectedText } from "../src/ui/selected-material.ts";

// 探针只跑 React 生命周期，不绘制 DOM。
function probe(t, hook) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const ownerDocument = { addEventListener() {} };
  globalThis.window = { document: ownerDocument, HTMLIFrameElement: class {} };
  const root = createRoot({ nodeType: 1, tagName: "DIV", ownerDocument, addEventListener() {} });
  t.after(async () => {
    await act(async () => root.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.window;
  });
  let value;
  function Probe({ args }) {
    value = hook(...args);
    return null;
  }
  return async (...args) => {
    await act(async () => root.render(createElement(Probe, { args })));
    return value;
  };
}

test("刷新保留编辑，保存后忽略旧读，切换同名工作区立即隐藏旧内容", async t => {
  const render = probe(t, useSelectedText);
  const path = "a/report-ai.md";
  const pending = Promise.withResolvers();
  const read = t.mock.fn(async () => ({ content: "old" }));
  const bridge = { scope: { scopeId: "a" }, fs: { readText: read } };
  const show = (entry, drafts = {}) => render(bridge, path, entry, drafts);
  const entry = { directory: "a" };
  const a = await show(entry);
  assert.equal(a.content, "old");
  await act(async () => a.setEditing(true));
  read.mock.mockImplementation(() => pending.promise);
  const refresh = { ...entry };
  const b = await show(refresh);
  assert.equal(b.content, "old");
  assert.equal(b.loading, false);
  assert.equal(b.editing, true);
  assert.equal(read.mock.callCount(), 2);
  await act(async () => b.saved("new"));
  await act(async () => pending.resolve({ content: "stale" }));
  assert.equal((await show(refresh)).content, "new");
  assert.equal(read.mock.callCount(), 2);
  assert.equal((await show(refresh)).editing, false);
  read.mock.mockImplementation(async () => ({ content: "external" }));
  assert.equal((await show({ ...entry })).content, "external");
  bridge.scope.scopeId = "b";
  read.mock.mockImplementation(() => new Promise(() => {}));
  const c = await show(entry, { [path]: "draft" });
  assert.equal(c.content, "");
  assert.equal(c.loading, true);
  assert.equal(c.editing, true);
});

test("缺失笔记可直接新建，读取失败结束等待，重试成功后保留上一次正文", async t => {
  const render = probe(t, useSelectedText);
  const readText = t.mock.fn(async () => { throw Error("暂时无法读取"); });
  const bridge = { scope: {}, fs: { readText }, ui: { toast: t.mock.fn() } };
  const show = (humanReport = true) => render(bridge, "a/report-human.md", { directory: "a", files: { humanReport } }, {});
  assert.equal((await show(false)).content, "");
  assert.equal(readText.mock.callCount(), 0);
  // 在另一份资料上模拟第一次加载失败。
  bridge.scope.scopeId = "b";
  const failed = await show();
  assert.equal(failed.loading, false);
  assert.equal(failed.failed, true);
  readText.mock.mockImplementationOnce(async () => ({ content: "已恢复" }));
  assert.equal((await show()).failed, false);
  assert.equal((await show()).content, "已恢复");
  assert.equal(bridge.ui.toast.mock.callCount(), 2);
});

test("规范记录和简报只读取变动的版本，旧桥仍后台核对", async t => {
  const render = probe(t, useSelectedText);
  const invoke = t.mock.fn(async (_, { directory }) => ({ raw: directory }));
  const readText = t.mock.fn(async path => ({ content: path }));
  const bridge = { scope: {}, invoke, fs: { readText } };
  const record = (directory, recordStamp) =>
    render(bridge, directory + "/record.json", { directory, recordStamp }, {});
  for (let i = 0; i < 6; i++) assert.equal((await record("a", "1")).content, "a");
  assert.equal(invoke.mock.callCount(), 1);
  await record("a", "2");
  await record("b", "2");
  assert.equal(invoke.mock.callCount(), 3);
  await record("b");
  await record("b");
  assert.equal(invoke.mock.callCount(), 5);

  const show = bytes => render(bridge, "briefings/a.md", { slug: "a", updatedAt: "v", bytes }, {});
  for (let i = 0; i < 6; i++) assert.equal((await show(10)).loading, false);
  assert.equal(readText.mock.callCount(), 1);
  const changed = await show(20);
  assert.equal(readText.mock.callCount(), 2);
  await act(async () => changed.saved("saved"));
  await show(20);
  assert.equal(readText.mock.callCount(), 3);
});

test("外部 PDF 同一核验版本只读一次，断链、替换和退出均释放，迟到结果不创建 URL", async t => {
  const create = t.mock.method(URL, "createObjectURL");
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const render = probe(t, useExternalPdf);
  const invoke = t.mock.fn(async () => ({ data: btoa("%PDF-example") }));
  const bridge = { scope: { scopeId: "a" }, invoke };
  const entry = { key: "a", directory: "a", reference: true, files: { pdf: false }, materialState: "reference", materialHash: "v1" };
  const first = await render(bridge, entry);
  assert.ok(first);
  for (let i = 0; i < 5; i++) assert.equal(await render(bridge, { ...entry }), first);
  assert.equal(invoke.mock.callCount(), 1);
  assert.equal(revoke.mock.callCount(), 0);
  const second = await render(bridge, { ...entry, materialHash: "v2" });
  assert.notEqual(second, first);
  assert.equal(await render(bridge, { ...entry, materialState: "brokenReference" }), null);
  const third = await render(bridge, entry);
  const late = Promise.withResolvers();
  invoke.mock.mockImplementation(() => late.promise);
  assert.equal(await render(bridge, { ...entry, key: "b" }), null);
  await render(bridge, null);
  await act(async () => late.resolve({ data: btoa("%PDF-late") }));
  assert.equal(create.mock.callCount(), 3);
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments[0]), [first, second, third]);
});
