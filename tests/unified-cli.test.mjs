import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("统一入口只切换本插件命令的展示，独立帮助和参数仍可直接使用", async (t) => {
  const home = await mkdtemp(path.join(tmpdir(), "literature-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prefix = "dashbear plugin literature";
  const run = (value, ...args) => JSON.parse(execFileSync(
    process.execPath, ["--import", "tsx", "src/cli/main.ts", ...args, "--json"],
    {
      encoding: "utf8", windowsHide: true,
      env: {
        ...process.env, DASHBEAR_HOME: home, DASHBEAR_CLI_PREFIX: value,
        DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH: path.join(home, "overrides.json"),
      },
    },
  ));
  const hosted = run(prefix, "--help").catalog.commands;
  const original = run(undefined, "--help").catalog.commands;
  const forged = run(prefix + " && extra", "--help").catalog.commands;
  assert.deepEqual(forged, original);
  assert.deepEqual(hosted, original.map((row) => ({
    ...row, examples: row.examples.map((s) => s.replace(/^dashbear-literature /, prefix + " ")),
  })));
  const guide = run(prefix, "guide");
  assert.equal(guide.cli.help, prefix + " --help --json");
  assert.deepEqual(guide.cli.commands, hosted.map((row) => row.command));
  assert.doesNotMatch(JSON.stringify(guide), /dashbear-literature\s|DASHBEAR_EXPERT_CLI/);
  const topic = run(prefix, "guide", "entry", "gent_lit_corpus_practice");
  assert.ok(topic.entry.content.includes(prefix + " "));
  assert.doesNotMatch(topic.entry.content, /dashbear-literature\s/);
  const { traceId, ...schema } = run(prefix, "schema", "library", "triage");
  const { traceId: directTrace, ...direct } = run(undefined, "schema", "library", "triage");
  assert.ok(traceId && directTrace);
  assert.deepEqual(schema, direct);
});
