import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { migrateLiteratureData, serviceProfileRoot, serverConfig, literatureTempDir } from "../src/user-data.ts";
import { defaultLiteratureConfigPath, ensureLiteratureConfig } from "../src/standalone/config.ts";
import { defaultLiteratureGuidanceOverridePath } from "../src/guidance/override-store.ts";

const join = path.join;
function put(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
function fixture(t) {
  const home = fs.mkdtempSync(join(os.tmpdir(), "lit-home-"));
  const previous = process.env;
  const local = join(home, "local");
  const root = join(home, ".dashbear");
  process.env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, TMP: home, TEMP: home, TMPDIR: home };
  t.after(() => {
    process.env = previous;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return {
    home, root, legacy: join(local, "DashBearLiterature"), data: join(root, "plugin-data", "literature"),
    oldService: join(home, "dashbear-plugin-literature-browser-profile", "persistent"),
  };
}
const read = file => fs.readFileSync(file, "utf8");

test("迁移默认配置、引用、日志和两套浏览器，保留源与新登录", async t => {
  const { home, root, legacy, data, oldService } = fixture(t);
  const log = join("logs", "literature-trace.ndjson");
  const cfg = JSON.stringify({ port: 8765, activeWorkspace: home, traceLogPath: join(legacy, log), extra: 1 });
  put(join(legacy, "config.json"), cfg);
  put(join(legacy, log), "{}");
  put(join(legacy, "references", "a.json"), "ref");
  put(join(legacy, "browser-profile", "persistent", "Cookies"), "CLI");
  put(join(oldService, "Cookies"), "service");
  const resolved = await ensureLiteratureConfig();
  assert.equal(resolved.port, 8765);
  assert.equal(resolved.activeWorkspace, home);
  assert.equal(resolved.traceLogPath, join(data, log));
  assert.equal(JSON.parse(read(join(data, "config.json"))).extra, 1);
  assert.equal(read(join(legacy, "config.json")), cfg);
  assert.equal(read(join(data, log)), "{}");
  assert.equal(read(join(data, "references", "a.json")), "ref");
  assert.equal(read(join(data, "browser-profile", "persistent", "Cookies")), "CLI");
  const cookies = join(serviceProfileRoot(), "persistent", "Cookies");
  assert.equal(read(cookies), "service");
  put(cookies, "renewed");
  put(join(oldService, "SingletonLock"), "busy");
  assert.deepEqual(migrateLiteratureData().imported, []);
  assert.equal(read(cookies), "renewed");
  assert.equal(read(join(oldService, "Cookies")), "service");
  assert.equal(literatureTempDir(), join(root, "tmp"));
  assert.equal(defaultLiteratureGuidanceOverridePath(), join(root, "guidance-overrides", "literature.json"));
});

test("旧登录被占用或包含目录链接时不发布半份资料，解除后可重试", t => {
  const { home, data, oldService } = fixture(t);
  put(join(oldService, "Cookies"), "service");
  const lock = join(oldService, "SingletonLock");
  put(lock, "busy");
  assert.throws(migrateLiteratureData, /关闭/);
  assert(!fs.existsSync(data));
  fs.unlinkSync(lock);
  const link = join(oldService, "external");
  fs.symlinkSync(home, link, "junction");
  assert.throws(migrateLiteratureData, /链接/);
  assert(!fs.existsSync(data));
  fs.unlinkSync(link);
  assert.equal(serviceProfileRoot(), join(data, "browser-profile"));
  assert.equal(read(join(serviceProfileRoot(), "persistent", "Cookies")), "service");
});

test("保留显式配置、开发环境、自定义用户目录与引导覆盖", async t => {
  const { home, legacy, data } = fixture(t);
  put(join(legacy, "config.json"), "invalid");
  const configPath = join(home, "server", "custom.json");
  await ensureLiteratureConfig({ configPath, defaultWorkspace: home });
  await serverConfig.run(configPath, async () => {
    await Promise.resolve();
    assert.equal(defaultLiteratureConfigPath(), configPath);
    assert.equal(serviceProfileRoot(), join(home, "server", "browser-profile"));
  });
  process.env.DASHBEAR_LITERATURE_CONFIG = join(home, "cli", "config.json");
  assert.equal(serviceProfileRoot(), join(home, "cli", "browser-profile"));
  delete process.env.DASHBEAR_LITERATURE_CONFIG;
  process.env.DASHBEAR_HOME = join(home, "custom");
  assert.equal(defaultLiteratureConfigPath(), join(home, "custom", "plugin-data", "literature", "config.json"));
  assert.equal(defaultLiteratureGuidanceOverridePath(), join(home, "custom", "guidance-overrides", "literature.json"));
  process.env.DASHBEAR_DEV_PROFILE = join(home, "dev");
  assert.equal(migrateLiteratureData().dataDir, join(home, "dev", "DashBear", "plugin-data", "literature"));
  assert(!fs.existsSync(data));
});

test("旧版非 Windows 路径、自定日志与已存在的新资料", async t => {
  const { home, data } = fixture(t);
  delete process.env.LOCALAPPDATA;
  const legacy = join(home, ".local", "share", "DashBearLiterature");
  const custom = join(home, "custom.log");
  put(join(legacy, "config.json"), JSON.stringify({ traceLogPath: custom }));
  put(join(legacy, "browser-profile", "persistent", "Cookies"), "old");
  const cookies = join(data, "browser-profile", "persistent", "Cookies");
  put(cookies, "new");
  assert.equal((await ensureLiteratureConfig()).traceLogPath, custom);
  assert.equal(read(cookies), "new");
});
