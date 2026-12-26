import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyPdfIdentity, decidePublication } from "../src/core/literature-download.ts";
import { normalizeItem } from "../src/library/import.ts";
import { scanLiteratureCorpus } from "../src/core/literature-corpus.ts";

const pdf = (...parts) => Buffer.from(["%PDF-1.3", ...parts, "%%EOF"].join("\n"), "latin1");
const info = (fields) => `1 0 obj\n<< ${fields} >>\nendobj\ntrailer << /Info 1 0 R >>`;
const stream = (n, body) => `${n} 0 obj\n<< /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`;

async function verifyBytes(t, bytes, expect) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lit-pdf-verify-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pdfPath = path.join(root, "sample.pdf");
  await fs.writeFile(pdfPath, bytes);
  return verifyPdfIdentity({ pdfPath, expect });
}

test("PDF /Info /Subject 中的 IEEE 分号格式 DOI 可提取为强标识，多 DOI 歧义不升格", async (t) => {
  const ieeeDoi = "10.1109/infcom.2005.1497898";
  const single = await verifyBytes(
    t,
    pdf(
      info("/Title (Scalable packet classification using distributed crossproducing of field labels) /Author (D.E. Taylor;J.S. Turner) /Subject (Proceedings IEEE 24th Annual Joint Conference;2005;1; ;10.1109/INFCOM.2005.1497898)"),
      stream(2, "BT\n(Body text)\nTj\nET"),
    ),
    { doi: ieeeDoi },
  );
  assert.equal(single.outcome, "verified", JSON.stringify(single));
  assert.equal(single.found.doi, ieeeDoi);
  assert.equal(decidePublication(single), "publish");
  assert.ok(single.evidence.some((e) => e.source === "info:subject" && e.strength === "strong" && e.snippet === ieeeDoi));

  // Subject 含两个不同 DOI 时不盲目升格为强标识
  const ambiguous = await verifyBytes(
    t,
    pdf(
      info("/Subject (Commentary on 10.1109/infcom.2005.1497898 and 10.1109/tnet.2024.3452780)"),
      stream(2, "BT\n(Body text)\nTj\nET"),
    ),
    { doi: ieeeDoi },
  );
  assert.equal(ambiguous.outcome, "unconfirmed", JSON.stringify(ambiguous));
  assert.equal(ambiguous.found.doi, null);
});

test("Acrobat Capture 逐词 Tm/Td 定位 PDF 按真实基线合并首页标题与作者，不拆成一词一行", async (t) => {
  const content = [
    "BT",
    "/F1 1 Tf",
    "24 0 0 24 142.8 716.2 Tm (Scalable ) Tj",
    "24 0 0 24 228.0 716.2 Tm (Packet ) Tj",
    "24 0 0 24 297.6 716.2 Tm (Classification ) Tj",
    "24 0 0 24 433.4 716.2 Tm (using ) Tj",
    "24 0 0 24 103.4 689.3 Tm (Distributed ) Tj",
    "24 0 0 24 215.8 689.3 Tm (Crossproducting ) Tj",
    "24 0 0 24 379.2 689.3 Tm (of ) Tj",
    "24 0 0 24 404.9 689.3 Tm (Field ) Tj",
    "24 0 0 24 460.8 689.3 Tm (Labels ) Tj",
    "11.5 0 0 11.6 230.6 660.2 Tm (David ) Tj",
    "12.0 0 0 11.6 261.4 660.2 Tm (E. ) Tj",
    "11.3 0 0 11.8 273.8 660.2 Tm (Taylor, ) Tj",
    "11.1 0 0 11.9 309.1 660.2 Tm (Jonathan ) Tj",
    "11.1 0 0 13.9 353.0 660.2 Tm (S. ) Tj",
    "11.0 0 0 12.0 364.8 660.2 Tm (Turner ) Tj",
    "10.8 0 0 11.6 245.5 646.8 Tm (Applied ) Tj",
    "11.5 0 0 11.6 284.6 646.8 Tm (Research ) Tj",
    "11.5 0 0 11.8 330.0 646.8 Tm (Laboratory ) Tj",
    "9.5 0 0 9.8 75.8 571.2 Tm (Abstract-A ) Tj",
    "2.7 0 Td (wide variety ) Tj",
    "-22.2 -1.02 Td (of packet classification) Tj",
    "ET",
  ].join("\n");

  // 即使无 DOI 且 /Info /Title 存在拼写笔误，仅靠首页标题 + 首作者也应稳定核验通过
  const res = await verifyBytes(
    t,
    pdf(
      info("/Title (Scalable packet classification using distributed crossproducing of field labels)"),
      stream(2, content),
    ),
    {
      title: "Scalable Packet Classification using Distributed Crossproducting of Field Labels",
      firstAuthor: "D.E. Taylor",
    },
  );
  assert.equal(res.outcome, "verified", JSON.stringify(res));
  assert.equal(res.statusDetail, "verified_by_title_and_author");
  assert.equal(res.found.title, "Scalable Packet Classification using Distributed Crossproducting of Field Labels");
  assert.deepEqual(res.found.authors, ["David E. Taylor", "Jonathan S. Turner"]);
  assert.deepEqual(res.matchedFields, ["title", "firstAuthor"]);
});

test("category 大小写自动规范化，add/import 拦截非法类别，扫描宽容大小写枚举", async (t) => {
  // normalizeItem 自动小写化合法枚举，拒绝非法字符串
  const ok = normalizeItem({ doi: "10.1109/tnet.2024.3452780", title: "Demo", category: " Frontier " });
  assert.equal(ok.category, "frontier");
  assert.throws(
    () => normalizeItem({ doi: "10.1109/tnet.2024.3452780", title: "Demo", category: "Packet Classification" }),
    /category 须为 foundational\/survey\/mainstream\/frontier\/baseline\/counter\/background 之一/,
  );

  // 磁盘扫描遇到历史首字母大写的 "Frontier" 正常归位为 frontier，不再报 unknown_category；真正的非法值仍报告
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lit-cat-scan-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const okDir = path.join(root, "literature", "papers", "doi-10.1109-demo-1");
  const badDir = path.join(root, "literature", "papers", "doi-10.1109-demo-2");
  await fs.mkdir(okDir, { recursive: true });
  await fs.mkdir(badDir, { recursive: true });
  await fs.writeFile(path.join(okDir, "record.json"), JSON.stringify({ key: "doi-10.1109-demo-1", title: "A", category: "Frontier" }));
  await fs.writeFile(path.join(badDir, "record.json"), JSON.stringify({ key: "doi-10.1109-demo-2", title: "B", category: "Related" }));
  const scan = await scanLiteratureCorpus(root);
  assert.equal(scan.entries.find((e) => e.key === "doi-10.1109-demo-1")?.category, "frontier");
  assert.equal(scan.issues.filter((i) => i.key === "doi-10.1109-demo-1").length, 0);
  assert.equal(scan.issues.filter((i) => i.key === "doi-10.1109-demo-2" && i.kind === "unknown_category").length, 1);
});
