// 界面壳层契约：输入法回车守卫、首帧零闪烁主题、语义色对比度与硬编码色收口。
// 行为类结论以隔离预览实拍为准，这里只钉住可静态核对的契约。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isConfirmEnter, isImeComposing } from "../src/ui/ime.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("文献在嵌入和独立模式下使用同一名称", async () => {
  const { LITERATURE_MANIFEST } = await import("../src/manifest.ts");
  for (const manifest of [JSON.parse(read("dashbear-plugin.json")), LITERATURE_MANIFEST]) {
    assert.equal(manifest.displayName, "文献");
    assert.equal(manifest.standaloneName, "文献");
    assert.equal(manifest.overview.title, "文献");
  }
});

const enter = (overrides = {}) => ({
  key: "Enter",
  isComposing: false,
  keyCode: 13,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  ...overrides,
});

test("输入法组合态的回车不算确认", () => {
  assert.equal(isConfirmEnter(enter()), true);
  assert.equal(isConfirmEnter(enter({ isComposing: true })), false, "isComposing");
  assert.equal(isConfirmEnter(enter({ keyCode: 229 })), false, "keyCode 229");
  assert.equal(isImeComposing({ isComposing: true, keyCode: 13 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 229 }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);
});

test("React 合成事件不暴露 isComposing 时读取 nativeEvent", () => {
  // 合成事件只有 keyCode，组合态标记在 nativeEvent 上。
  assert.equal(isConfirmEnter(enter({ isComposing: undefined, nativeEvent: { isComposing: true, keyCode: 13 } })), false, "nativeEvent.isComposing");
  assert.equal(isConfirmEnter(enter({ isComposing: undefined, nativeEvent: { isComposing: false, keyCode: 229 } })), false, "nativeEvent.keyCode 229");
  assert.equal(isConfirmEnter(enter({ isComposing: undefined, nativeEvent: { isComposing: false, keyCode: 13 } })), true);
  assert.equal(isConfirmEnter(enter({ nativeEvent: undefined })), true);
  assert.match(read("src/ui/ime.ts"), /native\?\.isComposing/);
});

test("带修饰键、长按重复与其他按键都不算确认", () => {
  assert.equal(isConfirmEnter(enter({ shiftKey: true })), false);
  assert.equal(isConfirmEnter(enter({ ctrlKey: true })), false);
  assert.equal(isConfirmEnter(enter({ metaKey: true })), false);
  assert.equal(isConfirmEnter(enter({ altKey: true })), false);
  assert.equal(isConfirmEnter(enter({ repeat: true })), false);
  assert.equal(isConfirmEnter(enter({ key: "a", keyCode: 65 })), false);
});

test("搜索、分诊备注、新建报告与工作目录输入框都走回车守卫", () => {
  const workspace = read("src/ui/LiteratureWorkspace.tsx");
  const standalone = read("src/ui/standalone/main.tsx");
  const embedded = read("src/ui/embedded-root.tsx");
  const guarded = (source) => source.match(/isConfirmEnter\(/g)?.length ?? 0;
  assert.equal(guarded(workspace), 4, "搜索、分诊备注、文件标识与报告标题");
  assert.equal(guarded(standalone), 1, "独立态工作目录输入框");
  // 不得再有裸的 Enter 判断。
  for (const [name, source] of [["LiteratureWorkspace.tsx", workspace], ["standalone/main.tsx", standalone]]) {
    assert.equal(/e\.key === "Enter"/.test(source), false, name + " 仍有裸 Enter 判断");
  }
  // 处理过的回车要先取消默认行为，且保留提交按钮供虚拟键盘使用。
  const handled = workspace.match(/if \(!isConfirmEnter\(e\)\) return;\s*e\.preventDefault\(\);/g) ?? [];
  assert.equal(handled.length, 4, "搜索、分诊备注、文件标识与报告标题");
  assert.match(workspace, /"保存分诊"\}<\/button>/);
  assert.match(workspace, />创建<\/button>/);
  // 全局快捷键在组字期间不响应。
  assert.match(embedded, /if \(isImeComposing\(event\)\) return;/);
  assert.match(workspace, /!isImeComposing\(e\) && tag !== "INPUT"/);
});

// ---- 颜色工具：sRGB 混合与 WCAG 对比度 ----
function parseHex(value) {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  assert.ok(m, "需要 #rrggbb 颜色：" + value);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}
function mix(a, b, ratio) {
  return a.map((channel, i) => Math.round(channel * ratio + b[i] * (1 - ratio)));
}
function luminance([r, g, b]) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(fg, bg) {
  const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}
function tokenBlock(css, selector) {
  const start = css.indexOf(selector + " {");
  assert.ok(start >= 0, "找不到 " + selector);
  const end = css.indexOf("}", start);
  const block = css.slice(start, end);
  return Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  );
}

const tokens = read("src/ui/styles/tokens.css");
const themes = {
  light: tokenBlock(tokens, ":root"),
  dark: tokenBlock(tokens, ':root[data-theme="dark"]'),
};

test("搜索占位符与正文次级文字达到 WCAG AA 4.5:1", () => {
  assert.match(read("src/ui/styles/base.css"), /\.db-search-box input::placeholder \{\s*color: var\(--muted\);/);
  for (const [name, vars] of Object.entries(themes)) {
    assert.ok(contrast(parseHex(vars["--muted"]), parseHex(vars["--pill"])) >= 4.5, name + " 占位符");
    assert.ok(contrast(parseHex(vars["--muted"]), parseHex(vars["--card"])) >= 4.5, name + " 次级文字");
    assert.ok(contrast(parseHex(vars["--fg-2"]), parseHex(vars["--card"])) >= 4.5, name + " 标签文字");
  }
});

test("语义徽标与提示条在浅色与暗色下都达到 4.5:1", () => {
  const css = read("src/ui/literature.css");
  const rules = [
    [".literature-root .db-pill.green", "--green", "--green-soft"],
    [".literature-root .db-pill.red", "--red", "--red-soft"],
    [".literature-root .db-pill.amber", "--amber", "--amber-soft"],
    [".literature-issues-strip", "--amber", "--amber-soft"],
  ];
  for (const [selector, ink, surface] of rules) {
    const rule = new RegExp(selector.replace(/[.[\]]/g, "\\$&") + " \\{[^}]*color-mix\\(in srgb, var\\(" + ink + "\\) (\\d+)%, var\\(--fg\\)\\)");
    const match = rule.exec(css);
    assert.ok(match, selector + " 应使用同色相深墨水");
    const ratio = Number(match[1]) / 100;
    for (const [name, vars] of Object.entries(themes)) {
      const fg = mix(parseHex(vars[ink]), parseHex(vars["--fg"]), ratio);
      const value = contrast(fg, parseHex(vars[surface]));
      assert.ok(value >= 4.5, `${selector} ${name} 对比度 ${value.toFixed(2)}:1`);
    }
  }
});

test("插件界面样式不再散落硬编码色", () => {
  const files = ["src/ui/literature.css", "src/ui/library-panel.css", "src/ui/standalone/standalone.css"];
  for (const file of files) {
    // 令牌定义本身（--scrim 等）是允许的唯一色值来源。
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*--[\w-]+:[^;]*;\s*$/gm, "");
    const hits = css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) ?? [];
    assert.deepEqual(hits, [], file + " 仍有硬编码色：" + hits.join(", "));
  }
});

test("首帧零闪烁主题：内联脚本先于样式包上色，取值与令牌一致", () => {
  const html = read("index.html");
  const script = html.indexOf("localStorage.getItem(\"literature:theme\")");
  const module = html.indexOf("<script type=\"module\"");
  assert.ok(script > 0, "缺少首帧主题脚本");
  assert.ok(module > script, "首帧主题脚本必须排在模块脚本之前");
  assert.match(html, /query\.get\("theme"\)/);
  assert.match(html, /query\.get\("accent"\)/);
  for (const [name, vars] of Object.entries(themes)) {
    const block = name === "light" ? /html \{ background: (#[0-9a-f]{6}); color: (#[0-9a-f]{6}); \}/ : /html\[data-theme="dark"\] \{ background: (#[0-9a-f]{6}); color: (#[0-9a-f]{6}); \}/;
    const match = block.exec(html);
    assert.ok(match, "缺少 " + name + " 首帧底色");
    assert.equal(match[1], vars["--bg"]);
    assert.equal(match[2], vars["--fg"]);
  }
  // 嵌入态在 React 挂载前同步应用 URL 主题，且不影响独立态保存的主题。
  const embedded = read("src/ui/embedded-root.tsx");
  assert.match(embedded, /get\("mode"\) === "embedded"\) \{\s*applyTheme\(readQueryFlag\("theme"\)/);
});

test("嵌入态不重复宿主壳层信息，窄窗按内容区宽度响应", () => {
  const css = read("src/ui/literature.css");
  assert.match(css, /\.literature-embedded-root \.literature-title \{[^}]*clip-path: inset\(50%\)/);
  assert.match(css, /container: lit-root \/ inline-size;/);
  assert.equal(/@media \(max-width/.test(css), false, "布局断点应使用容器查询");
  assert.match(read("src/ui/LiteratureWorkspace.tsx"), /embedded \? \(\s*\n\s*\/\/[^\n]*\n\s*<MoreMenu/);
});

test("文献列表按滚动区内部宽度排版，窄栏保留轮次、角色和分组", () => {
  const css = read("src/ui/literature.css");
  const workspace = read("src/ui/LiteratureWorkspace.tsx");
  assert.match(workspace, /className="literature-table-viewport">\s*<table/);
  assert.match(css, /\.literature-table-viewport\s*\{\s*container: lit-table \/ inline-size/);
  const compact = workspace.split('className="literature-paper-compact"')[1].split("</td>")[0];
  for (const field of ["surveyRound", "category", "year", "venue", "groupNames"]) {
    assert.ok(compact.includes(field), field);
  }
});

test("论文、报告和独立版指导的正文排在目录前，窄屏从右侧展开", () => {
  const workspace = read("src/ui/LiteratureWorkspace.tsx");
  const standalone = read("src/ui/standalone/main.tsx");
  for (const [source, layout] of [
    [workspace, "literature-browse-wrap"],
    [workspace, "literature-briefings-wrap"],
    [standalone, "literature-guidance-layout"],
  ]) {
    const start = source.indexOf('className="' + layout + '"');
    assert.ok(start >= 0, layout);
    const body = source.slice(start, source.indexOf("</aside>", start));
    assert.match(body, /literature-reader-pane.*?\.toggle\}.*?<\/section>.*?literature-list-pane.*?\.panel\}.*?\.close\}/s);
    assert.match(body, /<SideRailHandle \/>/);
    assert.match(body, /\.select\(\)/);
  }
  assert.doesNotMatch(workspace, /在左侧浏览论文/);
  assert.match(workspace, /suspended: Boolean\(showFilters && sidebar && scan\)/);
  const css = read("src/ui/literature.css");
  assert.match(read("src/ui/CatalogTools.tsx"), /<aside className="lit-tree".*>\s*<SideRailHandle \/>/);
  for (const name of ["lit-tree", "literature-list-pane"]) {
    const widths = [...css.matchAll(new RegExp("\\." + name + "\\s*\\{[^}]*?\\swidth: ([^;]+);", "g"))];
    assert.deepEqual(widths.map(match => match[1]), ["var(--db-side-rail-width, 336px)"]);
  }
  assert.match(css, /\.literature-list-pane\[hidden\] \{ display: none/);
  assert.match(css, /\[data-compact="true"\] > \.literature-list-pane[^}]*position: absolute;[^}]*inset: 6px 10px 6px auto/);
});

test("目录开关关联当前面板，测量前给正文留出完整宽度", async () => {
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { useReaderList } = await import("../src/ui/ReaderList.tsx");
  function Reader() {
    const list = useReaderList("browse", "论文列表");
    return h("div", list.layout, list.toggle, h("aside", list.panel, list.close));
  }
  const html = renderToStaticMarkup(h(Reader));
  const id = html.match(/aria-controls="([^"]+)"/)?.[1];
  assert.ok(id && html.includes('<aside id="' + id + '"'));
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<aside[^>]*hidden=""/);
  assert.match(html, /aria-label="收起论文列表"/);
});
