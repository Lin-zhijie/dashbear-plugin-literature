import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  const archive = pack("one");
  assert.ok(readFileSync(archive).equals(readFileSync(pack("two"))), "重复打包字节应相同");
  const files = run(work, "tar", "-tzf", archive).trim().split(/\r?\n/);
  assert.deepEqual(files, [...new Set(files)].sort());
  for (const name of files) {
    assert.match(name, /^(?:literature\.(?:md|png)|page\.md|README\.md|THIRD_PARTY_NOTICES\.md|(?:dashbear-plugin|package|release)\.json|(?:dist|dist-ui|guidance|licenses)\/[\w./-]+|scripts\/(?:install-cli|setup)\.mjs)$/);
    assert.doesNotMatch(name, /(?:^|\/)(?:\.|node_modules|runs\/|src\/|tests\/|literature\/)|\.map$/);
  }
  mkdirSync(dir);
  run(work, "tar", "-xzf", archive, "-C", dir);
  assert.equal(read(path.join(dir, "dist-ui/document-kit.json")).origin, "standalone");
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
    'let registration;',
    'plugin.registerMcpTools({registerTool(...args){registration=args}}, {mode:"embedded",traceSink:{async write(){}}}, {});',
    'const boot = async () => registration[1].outputSchema.parse((await registration[2]({category:"bootstrap"})).structuredContent);',
    'const bootstrap = await boot();',
    'plugin.registerExpertTools({registerTool(...args){registration=args}}, {workspaceRoot:process.env.HOME});',
    'const sessionGuide = await boot();',
    'const running = await startLiteratureStandaloneServer({port:0,defaultWorkspace:process.env.HOME});',
    'try {',
    ' const state = await (await fetch(running.uiUrl+"api/state?view=library")).json();',
    ' const ui = await (await fetch(running.uiUrl)).text();',
    ' console.log(JSON.stringify({name:registration[0],guides:bootstrap.entryIndex.length,entry:bootstrap.cli.path,cli:bootstrap.cli,expert:sessionGuide.cli,version:state.version,ui:ui.includes("id=\\"root\\"")}));',
    '} finally { await running.close(); }',
  ].join("\n")));
  assert.equal(result.name, "literature_get_guidance");
  assert.equal(result.guides, 9);
  assert.equal(result.entry, path.join(dir, "dist/cli/main.js"));
  assert.deepEqual(result.cli.commands, read(path.join(dir, "dist/cli/catalog.json")).commands.map(c => c.command));
  assert.match(result.cli.help, /main\.js' --help --json$/);
  assert.equal(result.version, version);
  assert.equal(result.ui, true);
  const session = path.join(work, "会话");
  const topic = path.join(work, "课题");
  mkdirSync(session);
  mkdirSync(topic);
  const expert = (...args) => JSON.parse(execFileSync(process.execPath, [result.entry, ...args, "--json"], {
    cwd: session, encoding: "utf8", windowsHide: true,
    env: { ...env, DASHBEAR_EXPERT_PLUGIN: "literature", DASHBEAR_EXPERT_ROOT: session, DASHBEAR_EXPERT_CLI: result.entry,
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
