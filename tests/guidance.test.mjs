import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  LITERATURE_GUIDANCE_CATEGORY,
  LITERATURE_WORKFLOW_CATEGORY,
  LiteratureGuidanceProvider,
  buildLiteratureGuidanceSnapshot,
  queryLiteratureGuidance,
} from "../src/guidance/literature-guidance.ts";
import { handleLiteratureBridgeAction } from "../src/bridge/actions.ts";

const LEGACY_ENTRY_IDS = [
  "gent_lit_master_guide",
  "gent_lit_dir_cs",
  "gent_lit_dir_ic",
  "gent_lit_dir_netcomm",
  "gent_lit_dir_neural_networks",
  "gent_lit_platform_observations",
  "gent_lit_corpus_practice",
];

const WORKFLOW_ENTRY_IDS = [
  "gent_lit_wf_survey",
  "gent_lit_wf_deep_read",
];

async function withTempOverridePath(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "literature-guidance-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, "literature.json");
}

test("includes literature_workflow Playbooks alongside all 7 legacy academic_search entries", async (t) => {
  const overridePath = await withTempOverridePath(t);
  const snapshot = await buildLiteratureGuidanceSnapshot("embedded", { overridePath });

  assert.deepEqual(
    snapshot.categories.map(c => c.id),
    [LITERATURE_WORKFLOW_CATEGORY.id, LITERATURE_GUIDANCE_CATEGORY.id],
  );
  assert.equal(snapshot.philosophyOverridden, false);
  assert.equal(snapshot.philosophy, snapshot.builtinPhilosophy);
  assert.match(snapshot.philosophy, /fcat_literature_workflow/);
  assert.match(snapshot.philosophy, /gent_lit_wf_survey/);
  assert.match(snapshot.philosophy, /gent_lit_wf_deep_read/);

  for (const mode of ["embedded", "standalone"]) {
    const guide = await queryLiteratureGuidance({ category: "bootstrap" }, mode, { overridePath });
    if (mode === "embedded") assert.match(guide.instructions.join("\n"), /link\.href.*paper.*material.*report-ai\.md.*report-human\.md.*briefing/);
    if (mode === "embedded") {
      assert.equal(guide.cli.kind, "host");
      assert.equal(guide.cli.path, undefined);
      assert.equal(guide.cli.help, "dashbear plugin literature --help --json");
    } else assert.ok(["missing","node","native"].includes(guide.cli.kind));
    if (guide.cli.kind !== "missing") {
      if (mode === "standalone") assert.ok(path.isAbsolute(guide.cli.path));
      assert.match(guide.cli.help, / --help --json$/);
      assert.doesNotMatch(guide.cli.help, /library triage/);
      assert.match(guide.cli.hint, /首次使用.*版本变化.*schema.*PATH/);
      assert.match(guide.cli.doctor, /doctor --json$/);
    }
    assert.ok(guide.philosophy.length <= 3000);
    // Wave 2 的入口预算以 Wave 1 实测值为界，不将新增命令手册放回总纲。
    assert.ok(guide.philosophy.length <= (mode === "embedded" ? 782 : 762));
    assert.ok(JSON.stringify(guide.entryIndex).length <= 1832);
    if (mode === "embedded") assert.match(guide.cli.hint, /dashbear tool literature_get_guidance -.*标准输入/);
    else assert.doesNotMatch(JSON.stringify(guide), /literature_get_guidance|research_get_topic|dashbear tool/);
    assert.ok(JSON.stringify(guide.entryIndex).length <= 3000);
    for (const row of guide.entryIndex)
      assert.deepEqual(Object.keys(row).sort(), ["id", "summary", "title", "triggers"]);
    assert.match(guide.philosophy, /先分诊.*core.*skim.*excluded/);
    assert.doesNotMatch(guide.philosophy, /只要用户要求|9 个无状态|literature_corpus/);
  }
  const entryIds = snapshot.entries.map(e => e.id);
  for (const id of [...WORKFLOW_ENTRY_IDS, ...LEGACY_ENTRY_IDS]) {
    assert.ok(entryIds.includes(id), `missing builtin entry ${id}`);
  }

  const survey = snapshot.entries.find(e => e.id === "gent_lit_wf_survey");
  assert.equal(survey?.categoryId, "fcat_literature_workflow");
  assert.equal(survey?.slug, "workflow-literature-survey");
  assert.equal(survey?.builtin, true);
  assert.equal(survey?.overridden, false);
  assert.equal(survey?.status, "active");
  assert.match(survey?.content ?? "", /library list/);
  assert.match(survey?.content ?? "", /report-ai\.md/);
  assert.match(survey?.content ?? "", /literature\/briefings\//);

  const deepRead = snapshot.entries.find(e => e.id === "gent_lit_wf_deep_read");
  assert.equal(deepRead?.categoryId, "fcat_literature_workflow");
  assert.equal(deepRead?.slug, "workflow-paper-deep-read");
  assert.match(deepRead?.content ?? "", /library prepare/);
  assert.match(deepRead?.content ?? "", /report-human\.md/);
  assert.match(deepRead?.content ?? "", /替换题名/);
  assert.match(deepRead.content, /已分诊为 .*core/);
  assert.match(deepRead.content, /corePending/);
  for (const entry of snapshot.entries)
    assert.doesNotMatch(entry.content, /读论文 =|literature_(?:search|corpus|citations|normalize|audit|download|verify_pdf|resolve|export)\b/);
  assert.match(snapshot.entries.find(e => e.id === "gent_lit_master_guide").content, /dashbear plugin literature guide entry ID.*9 项业务/);

  const wfQuery = await queryLiteratureGuidance({ category: "literature_workflow" }, "embedded", { overridePath });
  assert.deepEqual(wfQuery.entries?.map(e => e.id), WORKFLOW_ENTRY_IDS);

  const searchQuery = await queryLiteratureGuidance({ category: "academic_search" }, "embedded", { overridePath });
  assert.deepEqual(searchQuery.entries?.map(e => e.id), LEGACY_ENTRY_IDS);
});

test("supports overriding, disabling, and resetting builtin entries and bootstrap philosophy", async (t) => {
  const overridePath = await withTempOverridePath(t);
  const provider = new LiteratureGuidanceProvider({ overridePath });

  const initial = await provider.snapshot("embedded");
  const originalSurveyContent = initial.entries.find(e => e.id === "gent_lit_wf_survey")?.content ?? "";
  const originalPhilosophy = initial.philosophy;

  // Override builtin Playbook
  const afterOverride = await provider.saveEntry({
    entryId: "gent_lit_wf_survey",
    title: "定制调研 Playbook",
    summary: "团队定制的调研路线",
    content: "# 定制调研\n\n优先检索近两年顶会并输出对比矩阵。",
    triggers: ["团队调研"],
  }, "embedded");

  const overriddenSurvey = afterOverride.entries.find(e => e.id === "gent_lit_wf_survey");
  assert.equal(overriddenSurvey?.builtin, true);
  assert.equal(overriddenSurvey?.overridden, true);
  assert.equal(overriddenSurvey?.title, "定制调研 Playbook");
  assert.equal(overriddenSurvey?.content, "# 定制调研\n\n优先检索近两年顶会并输出对比矩阵。");
  assert.equal(overriddenSurvey?.builtinContent, originalSurveyContent);

  // AI query sees overridden content without leaking builtinContent
  const aiEntry = await provider.query({ entryId: "gent_lit_wf_survey" }, "embedded");
  assert.equal(aiEntry.entry?.title, "定制调研 Playbook");
  assert.equal(aiEntry.entry?.content, "# 定制调研\n\n优先检索近两年顶会并输出对比矩阵。");
  assert.equal(aiEntry.entry?.builtinContent, undefined);

  // Disable builtin entry: hidden from AI entryIndex/query, still visible in snapshot
  const afterDisable = await provider.saveEntry({
    entryId: "gent_lit_wf_survey",
    status: "disabled",
  }, "embedded");
  const disabledInSnap = afterDisable.entries.find(e => e.id === "gent_lit_wf_survey");
  assert.equal(disabledInSnap?.status, "disabled");
  assert.equal(disabledInSnap?.overridden, true);

  const aiBootstrap = await provider.query({ category: "bootstrap" }, "embedded");
  assert.ok(!aiBootstrap.entryIndex.some(e => e.id === "gent_lit_wf_survey"));
  await assert.rejects(() => provider.query({ entryId: "gent_lit_wf_survey" }, "embedded"));

  // Reset builtin entry restores factory seed
  const afterReset = await provider.resetEntry({ entryId: "gent_lit_wf_survey" }, "embedded");
  const restored = afterReset.entries.find(e => e.id === "gent_lit_wf_survey");
  assert.equal(restored?.overridden, false);
  assert.equal(restored?.status, "active");
  assert.equal(restored?.content, originalSurveyContent);
  assert.equal(restored?.builtinContent, undefined);

  // Override & reset bootstrap philosophy
  const afterPhil = await provider.saveEntry({
    isBootstrapPhilosophy: true,
    content: "# 自定义文献台总纲\n\n每次检索必须先确认实验硬件平台。",
  }, "embedded");
  assert.equal(afterPhil.philosophyOverridden, true);
  assert.equal(afterPhil.philosophy, "# 自定义文献台总纲\n\n每次检索必须先确认实验硬件平台。");
  assert.equal(afterPhil.customPhilosophy, afterPhil.philosophy);
  assert.equal(afterPhil.builtinPhilosophy, originalPhilosophy);

  const aiPhil = await provider.query({ category: "bootstrap" }, "embedded");
  assert.equal(aiPhil.philosophy, "# 自定义文献台总纲\n\n每次检索必须先确认实验硬件平台。");

  const afterPhilReset = await provider.resetEntry({ isBootstrapPhilosophy: true }, "embedded");
  assert.equal(afterPhilReset.philosophyOverridden, false);
  assert.equal(afterPhilReset.philosophy, originalPhilosophy);
  assert.equal(afterPhilReset.customPhilosophy, undefined);
});

test("supports custom entries and bridge actions shared between embedded and standalone modes", async (t) => {
  const overridePath = await withTempOverridePath(t);
  const prevEnv = process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH;
  process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH = overridePath;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH;
    else process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH = prevEnv;
  });

  const scope = { scopeId: "test", workspaceRoot: os.tmpdir(), displayName: "test" };

  // Save custom entry from embedded mode
  const createdSnap = await handleLiteratureBridgeAction(
    scope,
    "guidance.saveEntry",
    {
      categoryId: "literature_workflow",
      title: "硬件芯片专利排查清单",
      summary: "立项前额外核对专利与流片披露。",
      content: "# 专利排查\n\n核查近 5 年 ISSCC 与公开专利交集。",
      triggers: ["芯片立项", "专利核查"],
      taskTypes: ["literature_survey"],
    },
    "embedded",
  );

  const custom = createdSnap.entries.find(e => e.title === "硬件芯片专利排查清单");
  assert.ok(custom);
  assert.equal(custom.builtin, false);
  assert.equal(custom.categoryId, "fcat_literature_workflow");
  assert.equal(custom.status, "active");

  // Read back from standalone mode via guidance.getSnapshot (shared persistence)
  const standaloneSnap = await handleLiteratureBridgeAction(scope, "guidance.getSnapshot", {}, "standalone");
  assert.ok(standaloneSnap.entries.some(e => e.id === custom.id));

  // Verify AI query includes custom entry in literature_workflow
  const wfQuery = await queryLiteratureGuidance({ category: "literature_workflow" }, "standalone");
  assert.ok(wfQuery.entries?.some(e => e.id === custom.id));

  // Delete custom entry via guidance.resetEntry from standalone mode
  const afterDelete = await handleLiteratureBridgeAction(
    scope,
    "guidance.resetEntry",
    { entryId: custom.id },
    "standalone",
  );
  assert.ok(!afterDelete.entries.some(e => e.id === custom.id));

  // CLI supports guide literature_workflow and guide entry gent_lit_wf_deep_read
  const cliOut = JSON.parse(
    execFileSync(
      process.execPath,
      ["--import", "tsx", "src/cli/main.ts", "guide", "literature_workflow", "--json"],
      {
        cwd: path.resolve("."),
        encoding: "utf8",
        env: { ...process.env, DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH: overridePath },
      },
    ),
  );
  assert.equal(cliOut.ok, true);
  assert.deepEqual(cliOut.entries.map(e => e.id), WORKFLOW_ENTRY_IDS);

  const boot = await queryLiteratureGuidance({ category: "bootstrap" }, "embedded", { overridePath });
  assert.ok(boot.instructions.some(i => i.includes("useSystemProxy=false") && i.includes("dashbear plugin literature add")));
  const snap = await buildLiteratureGuidanceSnapshot("embedded", { overridePath });
  const surveyDoc = snap.entries.find(e => e.id === "gent_lit_wf_survey")?.content ?? "";
  assert.match(surveyDoc, /gent_lit_platform_observations/);
  assert.match(surveyDoc, /--metadata-only/);
  const corpusDoc = snap.entries.find(e => e.id === "gent_lit_corpus_practice")?.content ?? "";
  assert.match(corpusDoc, /dashbear plugin literature add --root W --doi/);
  const obsDoc = snap.entries.find(e => e.id === "gent_lit_platform_observations")?.content ?? "";
  assert.match(obsDoc, /stampPDF\/getPDF\.jsp/);
});
