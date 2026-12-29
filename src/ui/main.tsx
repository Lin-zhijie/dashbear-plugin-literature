/**
 * 文献台前端唯一入口：同一份 dist-ui/ 同时服务独立小核主页与大核 iframe 嵌入。
 *
 * - ?mode=embedded → 渲染嵌入式根组件（PostMessage 宿主桥）
 * - 其它            → 渲染独立小核主页（工作目录切换器、调研方法与设置）
 */

import React from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/base.css";
import "@dashbear/document-kit/styles.css";
import "@dashbear/ui-tokens/side-rail.css";
import { LiteratureEmbeddedRoot } from "./embedded-root.js";
import { LiteratureStandaloneApp } from "./standalone/main.js";

const mode = new URLSearchParams(window.location.search).get("mode");
const container = document.getElementById("root");

if (!container) {
  throw new Error("缺少 #root 挂载点");
}

createRoot(container).render(mode === "embedded" ? <LiteratureEmbeddedRoot /> : <LiteratureStandaloneApp />);
