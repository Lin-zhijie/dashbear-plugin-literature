import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";

const source = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
const read = file => JSON.parse(readFileSync(file, "utf8"));

test("可复现的文献台发行包支持离线安装、双模、命令迁移与完整性检查", async t => {
  const work = mkdtempSync(path.join(tmpdir(), "dashbear-release-"));
  t.after(() => rmSync(work, { recursive: true, force: true, maxRetries: 3 }));
  const home = path.join(work, "用户 空间");
  const bin = path.join(home, ".local", "bin");
  const dir = path.join(work, "文献台 版本");
  const env = {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: path.join(home, "local"),
    TMP: work, TEMP: work, TMPDIR: work, SystemRoot: process.env.SystemRoot,
    PATH: [bin, path.dirname(process.execPath), ...(win ? [path.join(process.env.SystemRoot, "System32")] : ["/usr/bin", "/bin"])].join(path.delimiter),
    DASHBEAR_LITERATURE_CONFIG: path.join(home, "config.json"),
    DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH: path.join(home, "overrides.json"),
  };
  const run = (cwd, exe, ...args) => execFileSync(exe, args, { cwd, encoding: "utf8", env, windowsHide: true, stdio: "pipe" });
  const node = (cwd, ...args) => run(cwd, process.execPath, ...args);
  const { version } = read(path.join(source, "package.json"));
  const pack = folder => {
    node(folder === "one" ? source : work, path.join(source, "scripts/pack-release.mjs"), path.join(work, folder));
    return path.join(work, folder, "dashbear-plugin-literature-" + version + ".tar.gz");
  };
  env.DASHBEAR_HOME = path.join(work, "build-home");
  const archive = pack("one");
  assert.ok(readFileSync(archive).equals(readFileSync(pack("two"))), "重复打包字节应相同");
  assert.deepEqual(readdirSync(path.join(env.DASHBEAR_HOME, "tmp")), []);
  delete env.DASHBEAR_HOME;
  const files = run(work, "tar", "-tzf", archive).trim().split(/\r?\n/);
  assert.deepEqual(files, [...new Set(files)].sort());
  for (const name of files) {
    assert.match(name, /^(?:literature\.(?:md|png)|page\.md|README\.md|THIRD_PARTY_NOTICES\.md|(?:dashbear-plugin|package|release)\.json|(?:dist|dist-ui|guidance|licenses)\/[\w./-]+|scripts\/(?:install-cli|setup)\.mjs)$/);
    assert.doesNotMatch(name, /(?:^|\/)(?:\.|node_modules|runs\/|src\/|tests\/|literature\/)|\.map$/);
  }
  mkdirSync(dir);
  run(work, "tar", "-xzf", archive, "-C", dir);
  assert.equal(read(path.join(dir, "dist-ui/document-kit.json")).origin, "standalone");
  const packaged = read(path.join(dir, "dashbear-plugin.json"));
  assert.equal(packaged.version, version);
  assert.deepEqual(packaged.ui.links, [
    { kind: "paper", label: "论文", extensions: [".pdf"] },
    { kind: "briefing", label: "领域简报" },
    { kind: "material", label: "文献材料", extensions: [".md"] },
  ]);
  assert.equal(packaged.ui.entryHtml, "index.html");
  const normalizeText = text => text.replace(/\r\n/g, "\n");
  assert.equal(
    normalizeText(readFileSync(path.join(dir, packaged.expert.instructions), "utf8")),
    normalizeText(readFileSync(path.join(source, packaged.expert.instructions), "utf8")),
  );
  assert.ok(readFileSync(path.join(dir, packaged.expert.icon))
    .equals(readFileSync(path.join(source, packaged.expert.icon))));
  assert.equal(
    normalizeText(readFileSync(path.join(dir, "page.md"), "utf8")),
    normalizeText(readFileSync(path.join(source, "page.md"), "utf8")),
  );
  assert.ok(files.includes("dist-ui/" + packaged.ui.entryHtml));
  assert.ok(files.includes(packaged.standalone.cliEntry.replace(/^\.\//, "")));
  const entryHtml = readFileSync(path.join(dir, "dist-ui/index.html"), "utf8");
  assert.match(entryHtml, /id="root"/);
  const entryAssets = [...entryHtml.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)]
    .map(match => "dist-ui/" + match[1]);
  assert.ok(entryAssets.some(name => name.endsWith(".js")), "独立页面入口缺少脚本资源");
  for (const asset of entryAssets) assert.ok(files.includes(asset), "独立页面入口资源缺失 " + asset);
  assert.ok(files.includes("dist-ui/pdfjs/standard_fonts/LICENSE_LIBERATION"));
  assert.ok(files.includes("dist/core/literature-download-worker.py"));
  assert.ok(files.includes("licenses/zod.txt"));
  assert.equal(files.length, Object.keys(read(path.join(dir, "release.json")).files).length + 1);
  const verify = () => node(dir, "scripts/setup.mjs", "--embedded", "--no-shortcuts");
  verify();
  assert.equal(existsSync(home), false, "嵌入验收不能提前写入用户目录");

  const { createDashBearPlugin } = await import(pathToFileURL(path.join(dir, "dist/dashbear-entry.js")).href);
  const plugin = createDashBearPlugin();
  for (const asset of [plugin.manifest.expert.icon, plugin.manifest.expert.instructions, "page.md"])
    assert.ok(files.includes(asset));
  assert.deepEqual(plugin.manifest.ui.links, packaged.ui.links);
  assert.equal((await plugin.getExpertGuidanceSnapshot()).entries.length, 9);
  const context = { mode: "embedded", traceSink: { async write() {} } };
  const mcp = new McpServer({ name: "test-host", version: "1" });
  plugin.registerMcpTools(mcp, context, {});
  await mcp.close();
  // Use an isolated child for calls that read user guidance or write a standalone config.
  const result = JSON.parse(node(dir, "--input-type=module", "-e", [
    'import { createDashBearPlugin } from "./dist/dashbear-entry.js";',
    'import { startLiteratureStandaloneServer } from "./dist/index.js";',
    'const plugin = createDashBearPlugin();',
    'let mcpRegistration;',
    'let expertRegistration;',
    'const mcpTools = [];',
    'const expertTools = [];',
    'plugin.registerMcpTools({registerTool(name,...args){mcpTools.push(name);mcpRegistration=[name,...args];}}, {mode:"embedded",traceSink:{async write(){}}}, {});',
    'const bootstrap = mcpRegistration[1].outputSchema.parse((await mcpRegistration[2]({category:"bootstrap"})).structuredContent);',
    'plugin.registerExpertTools({registerTool(name,...args){expertTools.push(name);expertRegistration=[name,...args];}}, {workspaceRoot:process.env.HOME});',
    'const sessionGuide = expertRegistration[1].outputSchema.parse((await expertRegistration[2]({category:"bootstrap"})).structuredContent);',
    'const running = await startLiteratureStandaloneServer({port:0,defaultWorkspace:process.env.HOME});',
    'try {',
    ' const state = await (await fetch(running.uiUrl+"api/state?view=library")).json();',
    ' const uiResponse = await fetch(running.uiUrl);',
    ' const ui = await uiResponse.text();',
    ' const script = ui.match(/<script[^>]+src="([^"]+)"/)?.[1];',
    ' const asset = script ? await fetch(new URL(script,running.uiUrl)) : null;',
    ' const uiAsset = asset ? (await asset.text()).length > 0 : false;',
    ' console.log(JSON.stringify({mcpTools,expertTools,name:expertRegistration[0],guides:bootstrap.entryIndex.length,expertMode:sessionGuide.mode,expertGuides:sessionGuide.entryIndex.length,expertInstructions:sessionGuide.instructions,cli:bootstrap.cli,expert:sessionGuide.cli,version:state.version,ui:uiResponse.ok&&ui.includes("id=\\"root\\""),uiScript:script,uiAsset}));',
    '} finally { await running.close(); }',
  ].join("\n")));
  assert.deepEqual(result.mcpTools, ["literature_get_guidance"]);
  assert.deepEqual(result.expertTools, ["literature_get_guidance"]);
  assert.deepEqual(plugin.manifest.layer1.tools, result.expertTools);
  assert.equal(result.name, result.expertTools[0]);
  assert.equal(result.guides, 9);
  assert.equal(result.expertMode, "bootstrap");
  assert.equal(result.expertGuides, 9);
  assert.ok(result.expertInstructions.some(line => line.includes("本课题")));
  assert.equal(result.cli.path, undefined);
  const entry = path.resolve(dir, read(path.join(dir, "package.json")).bin["dashbear-literature"]);
  assert.equal(entry, path.join(dir, "dist/cli/main.js"));
  assert.deepEqual(result.cli.commands, read(path.join(dir, "dist/cli/catalog.json")).commands.map(c => c.command));
  assert.equal(result.cli.help, "dashbear plugin literature --help --json");
  assert.equal(result.version, version);
  assert.equal(result.ui, true);
  assert.match(result.uiScript ?? "", /^\.\/assets\/.+\.js$/);
  assert.equal(result.uiAsset, true);
  assert.ok(files.includes("dist-ui/" + result.uiScript.replace(/^\.\//, "")));
  const session = path.join(work, "会话");
  const topic = path.join(work, "课题");
  mkdirSync(session);
  mkdirSync(topic);
  const expert = (...args) => JSON.parse(execFileSync(process.execPath, [entry, ...args, "--json"], {
    cwd: session, encoding: "utf8", windowsHide: true,
    env: { ...env, DASHBEAR_EXPERT_PLUGIN: "literature", DASHBEAR_EXPERT_ROOT: session, DASHBEAR_EXPERT_CLI: entry, DASHBEAR_CLI_PREFIX: "dashbear plugin literature",
      DASHBEAR_EXPERT_TOPIC_ROOT: topic, DASHBEAR_EXPERT_RESIDENT_ROOT: path.join(topic, "literature") },
  }));
  const boot = expert("guide", "bootstrap");
  assert.match(boot.philosophy, /本课题 literature/);
  assert.deepEqual(boot.cli, result.expert);
  assert.deepEqual(boot.cli.commands, expert("--help").catalog.commands.map(c => c.command));
  assert.ok(expert("add", "--title", "Bundled", "--metadata-only").ok);
  assert.equal(expert("library", "list").entries[0].title, "Bundled");
  assert.equal(existsSync(path.join(session, "literature")), false);
  assert.ok(existsSync(path.join(topic, "literature", "papers")));
  const command = win ? "dashbear-literature.cmd" : "dashbear-literature";
  const launch = (...args) => win
    ? run(work, path.join(env.SystemRoot, "System32", "cmd.exe"), "/d", "/c", command, ...args)
    : run(work, path.join(bin, command), ...args);
  const install = cwd => JSON.parse(node(cwd, "scripts/install-cli.mjs"));
  const target = path.join(bin, command);
  mkdirSync(bin, { recursive: true });
  writeFileSync(target, "user command");
  assert.equal(install(dir).status, "preserved");
  assert.equal(readFileSync(target, "utf8"), "user command");
  rmSync(target);
  assert.equal(install(dir).status, "installed");
  assert.equal(install(dir).status, "unchanged");
  assert.equal(JSON.parse(launch("--version")).version, version);
  assert.deepEqual(JSON.parse(launch("guide", "bootstrap", "--json")).cli, result.cli);
  const next = path.join(work, "更新目录");
  renameSync(dir, next);
  assert.equal(install(next).status, "installed");
  assert.equal(JSON.parse(launch("guide", "bootstrap", "--json")).cli.path, path.join(next, "dist/cli/main.js"));
  writeFileSync(target, "local edit");
  assert.equal(install(next).status, "preserved");
  assert.equal(readFileSync(target, "utf8"), "local edit");
  writeFileSync(path.join(next, "dist-ui/index.html"), "broken");
  assert.throws(() => node(next, "scripts/setup.mjs", "--embedded"), /文件校验失败/);
});
