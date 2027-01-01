import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canImportLegacy, pluginDataDir, tempDir, userHome } from "@dashbear/user-data";

// Scope --config to one standalone server, including nested library and download calls.
export const serverConfig = new AsyncLocalStorage<string>();
export const explicitConfig = () => serverConfig.getStore() ?? process.env.DASHBEAR_LITERATURE_CONFIG;

function inspect(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory() && !stat.isFile()) throw Error("文献台迁移不跟随链接或特殊文件：" + file);
  return stat;
}

function directory(file: string) {
  const stat = inspect(file);
  if (stat && !stat.isDirectory()) throw Error("文献台目录被文件占用：" + file);
  return !!stat;
}

// Chromium leaves ordinary LevelDB LOCK files even after clean shutdown.
// Refuse live singleton locks and verify a stable snapshot before publishing.
function snapshot(source: string, dest?: string): string[] {
  const entries: string[] = [];
  function visit(from: string, to?: string) {
    const stat = inspect(from);
    if (!stat || ["SingletonLock", "lockfile"].includes(path.basename(from))) throw Error("请关闭旧文献台浏览器后重试迁移：" + from);
    entries.push(JSON.stringify([from, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
    if (stat.isDirectory()) {
      if (to) fs.mkdirSync(to, { mode: 0o700 });
      for (const name of fs.readdirSync(from).sort()) visit(path.join(from, name), to && path.join(to, name));
    } else if (to) {
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    }
  }
  visit(source, dest);
  return entries;
}

const traceFile = path.join("logs", "literature-trace.ndjson");
function relocateTrace(file: string, legacy: string, dataDir: string) {
  const cfg = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (typeof cfg?.traceLogPath === "string" && path.isAbsolute(cfg.traceLogPath)
      && !path.relative(path.join(legacy, traceFile), cfg.traceLogPath)) {
    cfg.traceLogPath = path.join(dataDir, traceFile);
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  }
}

const profile = "browser-profile";
const separateProfile = "browser-profile-service";
const migrated = ".legacy-import-v1";

export function migrateLiteratureData() {
  const config = explicitConfig();
  const dataDir = config ? path.dirname(path.resolve(config)) : pluginDataDir("literature");
  const imported: string[] = [];
  const result = { dataDir, imported };
  if (config || !canImportLegacy()) return result;
  const parent = path.dirname(dataDir);
  const marker = path.join(dataDir, migrated);
  if (directory(parent) && directory(dataDir) && inspect(marker)?.isFile()) return result;

  const legacy = path.join(process.env.LOCALAPPDATA || path.join(userHome(), ".local", "share"), "DashBearLiterature");
  const oldBrowser = path.join(os.tmpdir(), "dashbear-plugin-literature-browser-profile");
  const plan = new Map<string, string>();
  if (directory(legacy)) {
    for (const name of ["config.json", "logs", "references", profile]) {
      const from = path.join(legacy, name);
      if (name === "config.json") {
        const stat = inspect(from);
        if (!stat) continue;
        if (!stat.isFile()) throw Error("旧文献台配置不是文件：" + from);
      } else if (!directory(from)) continue;
      plan.set(name, from);
    }
  }
  if (directory(oldBrowser) && directory(path.join(oldBrowser, "persistent"))) {
    const distinct = plan.has(profile) || directory(path.join(dataDir, profile));
    plan.set(distinct ? separateProfile : profile, path.join(oldBrowser, "persistent"));
  }

  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(parent, ".literature-"));
  try {
    const snapshots = new Map<string, string[]>();
    for (const [name, source] of plan) {
      if (inspect(path.join(dataDir, name))) continue;
      const dest = path.join(stage, name);
      const fromTemp = path.dirname(source) === oldBrowser;
      if (fromTemp) fs.mkdirSync(dest);
      snapshots.set(source, snapshot(source, fromTemp ? path.join(dest, "persistent") : dest));
      if (name === "config.json") relocateTrace(dest, legacy, dataDir);
      imported.push(name);
    }
    for (const [source, before] of snapshots) {
      const after = snapshot(source);
      if (before.length !== after.length || before.some((v, i) => v !== after[i]))
        throw Error("旧文献台资料正在变化，请关闭旧程序后重试迁移：" + source);
    }
    fs.writeFileSync(path.join(stage, migrated), "1\n");
    if (!directory(dataDir)) {
      fs.renameSync(stage, dataDir);
    } else if (!inspect(marker)) {
      // Recover after interruption. Never merge browser trees or replace a config.
      for (const name of [...imported, migrated]) {
        const dest = path.join(dataDir, name);
        const src = path.join(stage, name);
        if (inspect(dest)) continue;
        if (inspect(src)?.isFile()) fs.linkSync(src, dest);
        else fs.renameSync(src, dest);
      }
    } else imported.length = 0;
  } catch (error) {
    if (!inspect(marker)?.isFile()) throw error;
    imported.length = 0; // A concurrent process finished first.
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return result;
}

export function serviceProfileRoot() {
  const { dataDir } = migrateLiteratureData();
  const separate = path.join(dataDir, separateProfile);
  return directory(separate) ? separate : path.join(dataDir, profile);
}

export function literatureTempDir() {
  const config = explicitConfig();
  if (!config) return tempDir();
  const dir = path.join(path.dirname(path.resolve(config)), "tmp");
  if (!directory(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
