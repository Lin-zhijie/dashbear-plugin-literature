import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createDashBearPlugin } from "../src/dashbear-entry.ts";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "db-expert-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const key = "DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH";
  const original = process.env[key];
  process.env[key] = path.join(root, "overrides.json");
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
  for (const dir of ["input", "work", "output", "other"])
    await fs.mkdir(path.join(root, dir));
  return root;
}

const plugin = createDashBearPlugin();
const retired = /申请保留|工作副本在|已绑定 work/;
function tools(scope) {
  const handlers = {};
  plugin.registerExpertTools({ registerTool(id, spec, execute) {
    assert.doesNotMatch(JSON.stringify(spec), retired);
    handlers[id] = execute;
  } }, scope);
  return handlers;
}

test("专家资料、预览和工具使用相同的领域指导", async t => {
  const root = await setup(t);
  const { expert } = plugin.manifest;
  const icon = await fs.readFile(new URL("../" + expert.icon, import.meta.url));
  assert.ok(icon.length < 256 * 1024 && icon.readUInt32BE(0) === 0x89504e47);
  const md = await fs.readFile(new URL("../" + expert.instructions, import.meta.url), "utf8");
  assert.ok(md.includes(expert.name));
  const snapshot = await plugin.getExpertGuidanceSnapshot();
  const guide = tools({ workspaceRoot: root }).literature_get_guidance;
  const boot = (await guide({ category: "bootstrap" })).structuredContent;
  assert.equal(boot.philosophy, snapshot.philosophy);
  assert.equal(boot.cli.help, "dashbear plugin literature --help --json");
  assert.ok(boot.cli.commands.includes("library triage"));
  assert.ok(!boot.cli.commands.includes("doctor") && !boot.cli.commands.includes("library locate"));
  assert.equal(boot.cli.doctor, undefined);
  const env = { DASHBEAR_CLI_PREFIX: "dashbear plugin literature", DASHBEAR_EXPERT_CLI: fileURLToPath(new URL("../src/cli/main.ts", import.meta.url)) };
  assert.deepEqual(JSON.parse(cli(root, ["guide", "bootstrap"], env).text).cli, boot.cli);
  assert.deepEqual(JSON.parse(cli(root, ["--help"], env).text).catalog.commands.map(c => c.command), boot.cli.commands);
  assert.deepEqual(boot.instructions, snapshot.instructions);
  const all = await guide({ category: "all" });
  assert.doesNotMatch(JSON.stringify({ md, boot, snapshot, all }), retired);
  assert.ok(snapshot.entries.length);
});

function cli(root, args, env = {}) {
  const result = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("../src/cli/main.ts", import.meta.url)), ...args, "--json"], {
    encoding: "utf8", windowsHide: true,
    env: { ...process.env, DASHBEAR_EXPERT_ROOT: root, DASHBEAR_EXPERT_PLUGIN: "literature", ...env },
  });
  return { ok: result.status === 0, text: result.stdout + result.stderr };
}

test("会话根与命令行工作目录分离，拒绝串库、错误身份、目录联接", async t => {
  const root = await setup(t);
  const elsewhere = path.join(root, "other");
  const list = ["library", "list"];
  assert.equal(cli(root, [...list, "--root", elsewhere]).ok, false);
  assert.equal(cli(root, list, { DASHBEAR_EXPERT_PLUGIN: "news" }).ok, false);
  const boot = cli(root, ["guide", "bootstrap"]);
  assert.ok(boot.ok, boot.text);
  assert.doesNotMatch(boot.text, retired);
  assert.doesNotMatch(cli(root, ["--help"]).text, retired);
  await fs.symlink(elsewhere, path.join(root, "work", "linked"), "junction");
  assert.equal(cli(root, [...list, "--out", "work/linked/result.json"]).ok, false);
  assert.deepEqual(await fs.readdir(elsewhere), []);
});

test("旧宿主未指定根时忽略活动库，JSON 输入不可扩大读写范围", async t => {
  const root = await setup(t);
  const config = path.join(root, "config.json");
  await fs.writeFile(config, JSON.stringify({ activeWorkspace: path.join(root, "other") }));
  const env = { DASHBEAR_LITERATURE_CONFIG: config };
  const add = cli(root, ["add", "--title", "Local Sample", "--metadata-only"], env);
  assert.ok(add.ok, add.text);
  const list = cli(root, ["library", "list", "--out", "output/list.json"], env);
  assert.ok(list.ok, list.text);
  const data = JSON.parse(await fs.readFile(path.join(root, "output/list.json"), "utf8"));
  assert.equal(data.root, path.join(root, "work"));
  assert.equal(data.entries[0].title, "Local Sample");
  assert.doesNotMatch(JSON.stringify(data), retired);
  await fs.writeFile(path.join(root, "input/ex.json"), JSON.stringify({
    outputPath: path.join(root, "other/refs.bib"), records: [{ title: "Local Sample" }],
  }));
  assert.equal(cli(root, ["export", "--input", "input/ex.json", "--format", "bibtex"]).ok, false);
  assert.equal(cli(root, ["library", "list", "--out", "input/denied.json"]).ok, false);
  assert.deepEqual(await fs.readdir(path.join(root, "other")), []);
});

test("未关联 Run 时直读写课题文献库，私有草稿与多个关联 Run 可作输入和输出", async t => {
  const base = await setup(t);
  const topic = path.join(base, "topic");
  const session = path.join(base, "session");
  const resident = path.join(topic, "literature");
  const runs = ["one", "two"].map(id => path.join(topic, "runs", "change", id));
  for (const dir of [session, ...runs]) await fs.mkdir(dir, { recursive: true });
  const env = { DASHBEAR_EXPERT_TOPIC_ROOT: topic, DASHBEAR_EXPERT_RESIDENT_ROOT: resident };
  const exec = (args, extra) => cli(session, args, { ...env, ...extra });
  await fs.writeFile(path.join(session, "draft.json"), JSON.stringify({ title: "Direct study" }));
  const add = exec(["add", "--input", "draft.json", "--metadata-only"]);
  assert.ok(add.ok, add.text);
  const list = ["library", "list"];
  const other = cli(path.join(base, "other"), [...list, "--library", resident], env);
  assert.ok(other.ok, other.text);
  const data = JSON.parse(other.text);
  assert.equal(data.root, topic);
  assert.equal(data.entries[0].title, "Direct study");
  assert.deepEqual(await fs.readdir(session), ["draft.json"]);
  assert.deepEqual(await fs.readdir(topic), ["literature", "runs"]);
  assert.equal(exec([...list, "--root", session]).ok, false);
  assert.equal(exec(list, { DASHBEAR_EXPERT_RESIDENT_ROOT: topic }).ok, false);
  assert.equal(exec([...list, "--out", path.join(runs[0], "unlinked.json")]).ok, false);
  const extra = { DASHBEAR_EXPERT_RUN_ROOTS: JSON.stringify(runs) };
  const decisions = path.join(runs[0], "decisions.json");
  await fs.writeFile(decisions, JSON.stringify([data.entries[0].key]));
  const triage = exec(["library", "triage", "--from", decisions, "--depth", "core", "--run", "run-one"], extra);
  assert.ok(triage.ok, triage.text);
  const output = path.join(runs[1], "list.json");
  assert.ok(exec([...list, "--root", topic, "--out", output], extra).ok);
  assert.match(await fs.readFile(output, "utf8"), /run-one/);
  const help = exec(["library", "triage", "--help"]);
  assert.match(help.text, /--run/);
  assert.doesNotMatch(help.text, /work\/literature/);
  await fs.symlink(runs[0], path.join(resident, "linked"), "junction");
  assert.equal(exec([...list, "--out", path.join(resident, "linked/o.json")]).ok, false);
  const boot = exec(["guide", "bootstrap"]);
  assert.match(boot.text, /本课题 literature/);
  const names = JSON.parse(exec(["--help"]).text).catalog.commands.map(c => c.command);
  assert.deepEqual(JSON.parse(boot.text).cli.commands, names);
  assert.ok(!names.includes("doctor") && !names.includes("library locate"));
  assert.doesNotMatch(boot.text, retired);
});

test("专家指导跨实例持久生效，恢复默认保留外部客户端的覆写", async t => {
  const root = await setup(t);
  const scope = { workspaceRoot: root };
  const bridge = (action, data) => plugin.handleBridgeAction(scope, "guidance." + action, data);
  const philosophy = { isBootstrapPhilosophy: true };
  await bridge("saveEntry", { ...philosophy, content: "外部专用" });
  const file = process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH;
  const external = await fs.readFile(file, "utf8");
  const initial = await plugin.getExpertGuidanceSnapshot();
  const entryId = initial.entries[0].id;
  assert.notEqual(initial.philosophy, "外部专用");
  const guide = tools(scope).literature_get_guidance;
  const saved = await bridge("saveEntry", { expert: true, ...philosophy, content: "专家专用" });
  assert.equal(saved.philosophy, "专家专用");
  await bridge("saveEntry", { expert: true, entryId, content: "专家方法" });
  assert.equal((await bridge("getSnapshot", { expert: true })).philosophy, "专家专用");
  const snap = await createDashBearPlugin().getExpertGuidanceSnapshot();
  assert.equal(snap.entries.find(e => e.id === entryId).content, "专家方法");
  assert.equal((await guide({ category: "bootstrap" })).structuredContent.philosophy, "专家专用");
  assert.equal((await guide({ entryId })).structuredContent.entry.content, "专家方法");
  assert.match(cli(root, ["guide", "entry", entryId]).text, /专家方法/);
  assert.match(cli(root, ["guide", "bootstrap"]).text, /专家专用/);
  await bridge("resetEntry", { expert: true, entryId });
  await bridge("resetEntry", { expert: true, ...philosophy });
  assert.equal((await guide({ category: "bootstrap" })).structuredContent.philosophy, initial.philosophy);
  assert.equal((await guide({ entryId })).structuredContent.entry.content, initial.entries[0].content);
  assert.equal((await plugin.getGuidanceSnapshot("embedded")).philosophy, "外部专用");
  assert.equal(await fs.readFile(file, "utf8"), external);
});
