import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { z } from "zod";
import { catalogFor, checkGuidance, flagSchema, parseArgs } from "../src/cli/catalog.ts";
import { literatureOperations } from "../src/mcp/literature-tools.ts";
import { normalizeItem } from "../src/library/import.ts";
import { ingest } from "../src/library/ingest.ts";
import {
  verifyPdfIdentity,
  downloadLiteraturePdf,
  decidePublication,
  deriveSiteAdapterCandidates,
  isIeeeFastPathUrl,
} from "../src/core/literature-download.ts";

const ops = literatureOperations({});
const catalog = catalogFor(ops);
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "lit-identity-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("全命令参数表与 Zod 输入类型一致，数组和否定标志按命令处理", () => {
  for (const row of catalog.commands) {
    const props = z.toJSONSchema(flagSchema(ops, row.command), { io: "input" }).properties;
    for (const flag of row.flags) {
      const key = flag.name.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      assert.ok(Object.hasOwn(props,key));
      assert.equal(flag.type, ({ integer: "number", number: "number", boolean: "boolean", array: "repeatable" })[props[key].type] ?? "string", row.command + flag.name);
    }
  }
  const args = (...words) => parseArgs(words, ops).flags;
  assert.deepEqual(args("library","list","--group=a","--group","b","--no-children").group, ["a","b"]);
  assert.equal(args("library","list","--no-children").noChildren,true);
  assert.equal(args("citations","--key","a").key,"a");
  assert.equal(args("search","--no-compact").compact,false);
  assert.throws(() => args("search","--date-from=1777"), /--date-from.*1800.*2100/);
  assert.throws(() => args("search","--no-date-to"), /--no-date-to/);
});

test("CLI 真正执行日期检索，模拟 OpenAlex 回显请求与未压缩参考文献", async t => {
  const root = await fixture(t);
  const mock = "globalThis.fetch = async u => Response.json({results:[{filter:new URL(u).searchParams.get('filter'),referenced_works:['W1']}]})";
  for (const from of [["--date-from","2024"],["--date-from=2024"]]) {
    const child = spawnSync(process.execPath, ["--import","tsx","--import","data:text/javascript," + encodeURIComponent(mock),
      "src/cli/main.ts","search","--query","test","--source=openalex",...from,"--date-to","2026","--no-compact","--json"],
      { encoding:"utf8", env:{...process.env,DASHBEAR_LITERATURE_CONFIG:path.join(root,"config.json")} });
    assert.equal(child.status,0,child.stdout + child.stderr);
    const row = JSON.parse(child.stdout).records[0];
    assert.match(row.filter,/from_publication_date:2024-01-01,to_publication_date:2026-12-31/);
    assert.deepEqual(row.referenced_works,["W1"]);
  }
});

test("doctor 检出一级和二级命令缺失", () => {
  const result = checkGuidance(catalog, ["dashbear-literature CLI\ndashbear-literature library triage k\ndashbear plugin literature library future --json\ndashbear-literature unknown"]);
  assert.deepEqual(result.missing, ["library future","unknown"]);
  assert.match(result.message,/当前 CLI 二进制落后于引导文档，需重建\/更新 CLI/);
});

const id = "2401.01234", doi = "10.1234/sample";
const title = "Cache-Centric Scheduling for Shared Memory";
const expect = {title:"HARE: " + title, firstAuthor:"Jane Li"};
const pdf = (...parts) => Buffer.from(["%PDF-1.7",...parts,"%%EOF"].join("\n"),"latin1");
const info = fields => "1 0 obj\n<< " + fields + " >>\nendobj\ntrailer << /Info 1 0 R >>";
const stream = (n,header,body) => n + " 0 obj\n<< " + header + " >>\nstream\n" + body + "\nendstream\nendobj";
const page = (...lines) => stream(2,"",lines.map(l=>"("+l+") Tj").join("\n"));
async function inspect(t, bytes, expect) {
  const pdfPath = path.join(await fixture(t),"source.pdf");
  await fs.writeFile(pdfPath,bytes);
  return verifyPdfIdentity({pdfPath,expect});
}

test("Identity-H 水印用压缩 ToUnicode 解码，覆盖 bfchar、两种 bfrange 和命名表单", async t => {
  const text = "arXiv:" + id;
  const cmap = "begincmap\n3 beginbfchar\n<0001><0061>\n<0002><0072>\n<0003><0058>\nendbfchar\n2 beginbfrange\n<0004><0007>[<0069><0076><003a><002e>]\n<0010><0019><0030>\nendbfrange\nendcmap";
  const hex = [...text].map(c => ("arXiv:.".includes(c) ? 1 + "arXiv:.".indexOf(c) : 16 + Number(c)).toString(16).padStart(4,"0")).join("");
  for (const tag of ["/arXivStAmP true", "/Subtype /Form /Name /ArXivWatermark"]) {
    const result = await inspect(t,pdf(stream(2,tag + " /Resources << /Font << /F1 3 0 R >> >>","BT /F1 12 Tf [<" + hex + ">] TJ ET"),
      "3 0 obj << /Encoding /Identity-H /ToUnicode 4 0 R >> endobj",
      stream(4,"/Filter /FlateDecode",deflateSync(cmap).toString("latin1"))),{arxivId:id});
    assert.equal(result.outcome,"verified",JSON.stringify(result));
    assert.ok(result.evidence.some(e => e.strength === "strong" && e.page === 1 && e.source === "arxiv-stamp"));
  }
});

test("Info 与 arXiv DOI 反推，弱引用不否决强命中，强冲突优先", async t => {
  for (const field of ["/arXivID ("+id+")","/arxiv_id ("+id+")","/DOI (10.48550/arXiv."+id+")",
    "<prism:doi>10.48550/arXiv."+id+"</prism:doi>"]) {
    const r = await inspect(t,pdf(info(field),page("Other studies cite arXiv:2301.12345")),{arxivId:id});
    assert.equal(r.found.arxivId,id);
    assert.equal(decidePublication(r),"publish");
  }
  const conflict = await inspect(t,pdf(info("/arXivID ("+id+") /DOI (10.1234/wrong)"),page(title,"Jane Li")),{...expect,arxivId:id,doi});
  assert.equal(conflict.outcome,"contradicted");
  assert.equal(decidePublication(conflict),"discard");
});

test("模板标题不盖过多行首页，短姓只认首作者，缺一字段不判冲突", async t => {
  const header = info("/Title (usenix_tagline-CMYK) /Author (Jane Li)");
  const r = await inspect(t,pdf(header,page("Cache-Centric Scheduling","for Shared Memory","Jane Li, Ada Chen","Abstract")),expect);
  assert.equal(r.outcome,"verified");
  assert.equal(r.found.title,title);
  for (const lines of [[title],[title,"Amy Lin, Jane Li","Abstract","Li"],["Unrelated Study of Materials"]]) {
    const check = await inspect(t,pdf(header,page(...lines)),expect);
    assert.equal(check.outcome,"unconfirmed",JSON.stringify(check));
    assert.equal(decidePublication(check),"review");
  }
});

test("标题和作者均反证时即使 DOI 相同也不留候选，纯正文提及不能发布", async t => {
  const root = await fixture(t), outputPath = path.join(root,"paper.pdf");
  const get = body => downloadLiteraturePdf({outputPath, url:"https://example.org/source.pdf", engine:"http",expect:{...expect,doi}},
    {fetchFn:async()=>new Response(body)});
  const wrong = await get(pdf(info("/DOI (" + doi + ")"),page("Incompatible Study of Ocean Currents","Amy Lin","Abstract","Jane Li")));
  assert.equal(wrong.identityCheck.outcome,"contradicted");
  assert.deepEqual(await fs.readdir(root),[]);
  const uncertain = await get(pdf(page("This text mentions " + doi)));
  assert.equal(uncertain.path,null);
  assert.equal(uncertain.identityCheck.outcome,"unconfirmed");
  assert.equal(uncertain.identityCheck.pdfPath,uncertain.quarantinedPath);
  await fs.access(uncertain.quarantinedPath);
  await assert.rejects(fs.access(outputPath));
});

test("原始 arXiv 摘要和人工一句话分离，发表日期和期刊复用规范器", () => {
  const r = normalizeItem({ arxiv_id:id, published:"2024-01-20T00:00:00Z", journal_ref:"Example Conf", summary:"Full abstract", authors:[{name:"Jane Li"}] });
  assert.equal(r.abstract,"Full abstract");
  assert.equal(r.summary,undefined);
  assert.equal(r.year,2024);
  assert.equal(r.venue,"Example Conf");
  assert.equal(normalizeItem({arxivId:id,summary:"一句话"}).summary,"一句话");
});

async function add(t,data,fetchFn) {
  const root = await fixture(t);
  const result = (await ingest(root,[{data}],{online:true,engine:"http"},{fetchFn})).results[0];
  assert.ok(result.directory,JSON.stringify(result));
  const dir = path.join(root,result.directory);
  const record = JSON.parse(await fs.readFile(path.join(dir,"record.json"),"utf8"));
  return {root,dir,result,record};
}

test("在线 arXiv 解析一次，以用户标题和解析作者验证无标识 PDF", async t => {
  let calls = 0;
  const {record,result} = await add(t,{arxivId:id,title:expect.title},async url => {
    if (!url.includes("export.arxiv.org")) return new Response(pdf(page(title,"Jane Li")));
    calls++;
    return new Response("<feed><entry><id>https://arxiv.org/abs/"+id+"</id><title>Source title</title><published>2024-01-04</published><arxiv:journal_ref>Example Conf</arxiv:journal_ref><author><name>Jane Li</name></author></entry></feed>");
  });
  assert.equal(calls,1);
  assert.equal(result.identity,"verified");
  assert.equal(record.title,expect.title);
  assert.deepEqual(record.authors,["Jane Li"]);
  assert.equal(record.year,2024);
  assert.equal(record.venue,"Example Conf");
  assert.equal(record.field_sources.authors[0].platform,"arxiv");
  assert.equal(record.field_sources.title[0].platform,"generic");
});

test("解析限流时仅从已核验 PDF 回填，未确认候选独立存放并记录 found", async t => {
  const run = bytes => add(t,{arxivId:id},async url => url.includes("export.arxiv.org") ? new Response("",{status:429}) : new Response(bytes));
  const good = await run(pdf(info("/arXivID ("+id+")"),page(title,"Jane Li")));
  assert.equal(good.record.title,title);
  assert.deepEqual(good.record.authors,["Jane Li"]);
  assert.deepEqual(good.record.evidence.pdfFields,["title","authors"]);
  assert.equal(good.record.year,undefined);
  assert.equal(good.record.venue,undefined);
  const unclear = await run(pdf(page(title,"Jane Li")));
  assert.equal(unclear.result.status,"review");
  assert.equal(unclear.record.title,undefined);
  assert.equal(unclear.record.evidence.verification.found.title,title);
  assert.deepEqual(await fs.readdir(unclear.dir),["record.json"]);
  await fs.access(path.join(unclear.root,unclear.record.evidence.candidate));
});

test("页树决定首页，后页作者不参与，正文引用不能冒充水印", async t => {
  const tree = "10 0 obj << /Type /Catalog /Pages 11 0 R >> endobj\n11 0 obj << /Kids [12 0 R 13 0 R] >> endobj\n" +
    "12 0 obj << /Type /Page /Contents [4 0 R 5 0 R] >> endobj\n13 0 obj << /Type /Page /Contents 2 0 R >> endobj\ntrailer << /Root 10 0 R >>";
  const result = await inspect(t,pdf(tree,page(title,"Jane Li","Abstract","arXiv:2301.12345"),
    stream(4,"","("+title+") Tj"),stream(5,"","(Amy Lin) Tj")),expect);
  assert.equal(result.outcome,"unconfirmed");
  assert.deepEqual(result.found.authors,["Amy Lin"]);
  assert.ok(result.evidence.some(e => e.page === 2 && e.source === "body"));
  const stamp = await inspect(t,pdf(page("arXiv:"+id+" [cs.AR]","References","arXiv:2301.12345")),{arxivId:id});
  assert.equal(stamp.outcome,"verified");
});

test("补下已有 DOI 条目时，以补齐的书目核验无标识首页，既有人工字段不改", async t => {
  const root = await fixture(t);
  const first = await ingest(root,[{data:{doi,title:expect.title}}],{});
  const later = await ingest(root,[{data:{doi}}],{online:true,engine:"http"},{fetchFn:async url => {
    if (url.includes("doiRA")) return Response.json([{RA:"Crossref"}]);
    if (url.includes("api.crossref.org")) return Response.json({message:{DOI:doi,title:["Other Title"],
      author:[{given:"Jane",family:"Li"}],issued:{"date-parts":[[2024]]},"container-title":["Example Conf"]}});
    return new Response(pdf(page(title,"Jane Li")));
  }});
  assert.equal(later.results[0].identity,"verified",JSON.stringify(later));
  const record = JSON.parse(await fs.readFile(path.join(root,first.results[0].directory,"record.json"),"utf8"));
  assert.equal(record.title,expect.title);
  assert.equal(record.field_sources.title[0].platform,"generic");
  assert.equal(record.field_sources.authors[0].platform,"crossref");
  assert.deepEqual(record.evidence.verification.matchedFields,["title","firstAuthor"]);
});

test("弱 XMP 作者和标题可展示但不能确认，模板作者不能用于回填", async t => {
  const xmp = "<dc:title><rdf:li>"+title+"</rdf:li></dc:title><dc:creator><rdf:li>Jane Li</rdf:li></dc:creator>";
  const weak = await inspect(t,pdf(xmp),expect);
  assert.equal(weak.outcome,"unconfirmed");
  assert.deepEqual(weak.found.authors,["Jane Li"]);
  assert.deepEqual(weak.matchedFields,[]);
  const strong = await inspect(t,pdf(info("/Title (sponsor_logo) /Author (Jane Li) /DOI ("+doi+")")),{doi});
  assert.equal(strong.outcome,"verified");
  assert.deepEqual(strong.found.authors,[]);
  assert.equal(normalizeItem({arxiv_id:id,summary:"Abstract from raw record"}).summary,undefined);
});

test("IEEE Xplore 适配器优先派生 stampPDF/getPDF.jsp，WAF 202 自动直取 PDF 且 auto 走 HTTP 快路径", async t => {
  const fromDoc = deriveSiteAdapterCandidates("https://ieeexplore.ieee.org/document/10670313/", "<html></html>");
  assert.equal(fromDoc[0]?.url, "https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=10670313");
  assert.equal(fromDoc[0]?.priority, 98);
  assert.equal(fromDoc[1]?.url, "https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=10670313");

  const fromStamp = deriveSiteAdapterCandidates("https://ieeexplore.ieee.org/stamp/stamp.jsp?tp=&arnumber=10171802", "<html></html>");
  assert.equal(fromStamp.length, 1);
  assert.equal(fromStamp[0]?.url, "https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=10171802");

  assert.equal(isIeeeFastPathUrl("https://doi.org/10.1109/tnet.2024.3452780"), true);
  assert.equal(isIeeeFastPathUrl("https://ieeexplore.ieee.org/document/10670313/"), true);
  assert.equal(isIeeeFastPathUrl("https://dl.acm.org/doi/10.1145/12345"), false);

  const ieeeDoi = "10.1109/tnet.2024.3452780";
  const seenUrls = [];
  const ieeeFetch = async (rawUrl) => {
    const u = String(rawUrl);
    seenUrls.push(u);
    if (u.startsWith("https://doi.org/10.1109/")) {
      return new Response("", { status: 302, headers: { location: "https://ieeexplore.ieee.org/document/10670313/" } });
    }
    if (u === "https://ieeexplore.ieee.org/document/10670313/") {
      return new Response("", { status: 202, headers: { "x-amzn-waf-action": "challenge" } });
    }
    if (u === "https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=10670313") {
      return new Response(pdf(info("/DOI (" + ieeeDoi + ")"), page("DBTable: Fast Packet Classification", "Jane Li")), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  // engine=http 遇到落地页 WAF 202 不提前熔断，直接提取 arnumber 请求 stampPDF/getPDF.jsp
  const outHttp = path.join(await fixture(t), "ieee-http.pdf");
  const rHttp = await downloadLiteraturePdf(
    { url: "https://doi.org/" + ieeeDoi, outputPath: outHttp, engine: "http", expect: { doi: ieeeDoi } },
    { fetchFn: ieeeFetch },
  );
  assert.equal(rHttp.manifest.downloadStatus, "downloaded", JSON.stringify(rHttp));
  assert.equal(rHttp.manifest.engine, "http");
  assert.equal(rHttp.identityCheck?.outcome, "verified");
  assert.ok(seenUrls.includes("https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=10670313"));

  // engine=auto 对 IEEE DOI 优先走 HTTP 快路径，不依赖浏览器 worker
  const outAuto = path.join(await fixture(t), "ieee-auto.pdf");
  const rAuto = await downloadLiteraturePdf(
    { url: "https://doi.org/" + ieeeDoi, outputPath: outAuto, engine: "auto", expect: { doi: ieeeDoi } },
    { fetchFn: ieeeFetch, workerPath: "/nonexistent/worker.py" },
  );
  assert.equal(rAuto.manifest.downloadStatus, "downloaded", JSON.stringify(rAuto));
  assert.equal(rAuto.manifest.engine, "http");

  // 若连 stampPDF/getPDF.jsp 本身也返回 WAF 202，则正常上报 VerificationRequired，不死循环
  const outBlocked = path.join(await fixture(t), "ieee-blocked.pdf");
  const rBlocked = await downloadLiteraturePdf(
    { url: "https://doi.org/" + ieeeDoi, outputPath: outBlocked, engine: "http" },
    {
      fetchFn: async (rawUrl) => {
        const u = String(rawUrl);
        if (u.startsWith("https://doi.org/")) {
          return new Response("", { status: 302, headers: { location: "https://ieeexplore.ieee.org/document/10670313/" } });
        }
        return new Response("", { status: 202, headers: { "x-amzn-waf-action": "challenge" } });
      },
    },
  );
  assert.equal(rBlocked.manifest.downloadStatus, "verification_required");
  assert.equal(rBlocked.manifest.failureKind, "VerificationRequired");
});

test("ingest 主 URL 断连或预印本缺 DOI 时，自动回退官方 DOI 获取已核验正文", async t => {
  const ieeeDoi1 = "10.1109/tnet.2018.2797690";
  const deadFallback = await add(
    t,
    { doi: ieeeDoi1, title: "Dead Homepage Paper", authors: ["Jane Li"], year: 2018, venue: "ToN", url: "https://dead-homepage.invalid/paper.pdf" },
    async (rawUrl) => {
      const u = String(rawUrl);
      if (u.includes("dead-homepage.invalid")) throw new Error("connect ETIMEDOUT");
      if (u === "https://doi.org/" + ieeeDoi1) {
        return new Response(pdf(info("/DOI (" + ieeeDoi1 + ")"), page("Dead Homepage Paper", "Jane Li")), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  );
  assert.equal(deadFallback.result.status, "added", JSON.stringify(deadFallback.result));
  assert.equal(deadFallback.result.identity, "verified");
  assert.ok(deadFallback.record.evidence.manifest.warnings.some((w) => w.includes("fell back to https://doi.org/" + ieeeDoi1)));

  const ieeeDoi2 = "10.1109/infcom.2013.6567005";
  const preprintFallback = await add(
    t,
    { doi: ieeeDoi2, title: "Diplomat Preprint Paper", authors: ["Jane Li"], year: 2013, venue: "INFOCOM", url: "https://author.example.edu/preprint.pdf" },
    async (rawUrl) => {
      const u = String(rawUrl);
      if (u.includes("author.example.edu")) {
        // 模拟作者主页预印本：无 DOI 且首页信息不足导致无法发布
        return new Response(pdf(page("Draft manuscript without metadata")), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      if (u === "https://doi.org/" + ieeeDoi2) {
        return new Response(pdf(info("/DOI (" + ieeeDoi2 + ")"), page("Diplomat Preprint Paper", "Jane Li")), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  );
  assert.equal(preprintFallback.result.status, "added", JSON.stringify(preprintFallback.result));
  assert.equal(preprintFallback.result.identity, "verified");
  assert.ok(preprintFallback.record.evidence.manifest.warnings.some((w) => w.includes("fell back to https://doi.org/" + ieeeDoi2)));
});
