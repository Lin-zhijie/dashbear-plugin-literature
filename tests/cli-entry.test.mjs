import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hostCli, pairedCli, executable } from "../src/cli/entry.ts";
import { defaultCli } from "../src/cli/doctor.ts";
import { queryLiteratureGuidance } from "../src/guidance/literature-guidance.ts";
import { literatureGuidanceOutputSchema, literatureOperations } from "../src/mcp/literature-tools.ts";
import { catalogFor } from "../src/cli/catalog.ts";

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cli space '试验-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("入口缺失、含空格和单引号、脚本回退与 PATH 相对目录拦截", async t => {
  const dir = await fixture(t);
  assert.equal(pairedCli(dir).kind, "missing");
  assert.equal((await defaultCli(dir)).status, "missing");
  assert.equal((await defaultCli("." + path.delimiter + dir)).status, "unverified");
  await fs.writeFile(path.join(dir,"main.js"), "");
  const js = pairedCli(dir);
  assert.equal(js.kind, "node");
  assert.ok(js.help.includes(process.platform === "win32" ? "space ''试验" : "space '\\''试验"));
  const binary = path.join(dir, executable);
  await fs.writeFile(binary,"", {mode:0o755});
  assert.equal(pairedCli(dir).kind, "native");
  await fs.utimes(binary, new Date(0), new Date(0));
  assert.equal(pairedCli(dir).kind, "node");
});

test("双模 bootstrap 经过 MCP 输出校验后保留各自入口，非入口不扩展", async t => {
  const overridePath = path.join(await fixture(t), "overrides.json");
  for (const mode of ["embedded", "standalone"]) {
    const guide = await queryLiteratureGuidance({category:"bootstrap"}, mode, {overridePath});
    const parsed = literatureGuidanceOutputSchema.parse({...guide,traceId:"test"});
    assert.deepEqual(parsed.cli, mode === "embedded" ? hostCli(false) : pairedCli());
    assert.deepEqual(parsed.cli.commands, catalogFor(literatureOperations({})).commands.map(c => c.command));
    assert.ok(parsed.cli.commands.includes("doctor"));
    assert.ok(parsed.cli.commands.includes("library locate"));
    const detail = await queryLiteratureGuidance({entryId:"gent_lit_corpus_practice"}, mode, {overridePath});
    assert.equal(detail.cli, undefined);
  }
});

// 产物回归需要先构建打包。默认源码测试不执行可能残留的旧二进制。
test("独立程序只读自检与不同 PATH 场景", {skip: process.env.DASHBEAR_TEST_PACKED !== "1"}, async t => {
  const dir = await fixture(t);
  const exe = path.join(dir, executable);
  await fs.copyFile(path.resolve("dist/cli", executable), exe);
  const empty = path.join(dir, "empty");
  await fs.mkdir(empty);
  const run = (args, search, cwd = empty, extras = {}) => {
    const result = spawnSync(exe, [...args, "--json"], {
      cwd, encoding:"utf8", timeout:15000,
      env: {SystemRoot:process.env.SystemRoot, PATH:search, DASHBEAR_LITERATURE_CONFIG:path.join(dir,"config.json"),
        DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH:path.join(dir,"override.json"), ...extras},
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  };
  const doctor = (...args) => run(["doctor"], ...args).comparison;
  const match = doctor(dir);
  assert.equal(match.status, "match");
  assert.equal(match.identical, true);
  assert.ok(match.paired.commands.includes("library triage"));
  assert.equal(doctor(empty).status, "missing");
  assert.equal(doctor(dir,dir).status, "unverified");
  assert.equal(doctor(dir,empty,{DASHBEAR_LITERATURE_PROBE:"1"}).status, "unverified");
  await fs.writeFile(path.join(empty,executable),"untrusted",{mode:0o755});
  assert.equal(doctor(empty, path.dirname(dir)).status, "unverified");
  assert.deepEqual(await fs.readdir(dir).then(files => files.sort()), [executable, "empty"].sort());
  const { cli } = run(["guide","bootstrap"],dir);
  assert.equal(cli.path, exe);
  assert.match(cli.help, / --help --json$/);
  assert.deepEqual(cli.commands, run(["--help"],dir).catalog.commands.map(c => c.command));

  // 在隔离的模拟安装目录放入 Node 本身。它不是文献 CLI，不能把返回值解释成零命令。
  const bin = path.join(dir, ".local", "bin");
  const invalid = path.join(bin, executable);
  await fs.mkdir(bin, {recursive:true});
  await fs.copyFile(process.execPath, invalid);
  const sha = createHash("sha256").update(await fs.readFile(invalid)).digest("hex");
  const home = { HOME:dir, USERPROFILE:dir };
  assert.equal(doctor(bin,empty,home).status, "unverified");
  await fs.writeFile(invalid + ".dashbear-sha256",sha);
  assert.equal(doctor(bin,empty,home).status, "failed");
});
