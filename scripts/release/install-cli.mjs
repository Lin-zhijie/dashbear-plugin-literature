// Install a per-user launcher only after the host has committed the plugin location.
// Leave existing native commands, local edits, symlinks and unrelated launchers alone.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const win = process.platform === "win32";
const arg = process.argv.indexOf("--bin");
const bin = arg < 0 ? path.join(homedir(), ".local", "bin") : path.resolve(process.argv[arg + 1]);
const main = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
const stem = "dashbear-literature";
const name = stem + (win ? ".cmd" : "");
const target = path.join(bin, name);
const receipt = target + ".dashbear-node.json";
const inspect = file => lstatSync(file, { throwIfNoEntry: false });
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
const batch = s => '"' + s.replaceAll("%", "%%") + '"';
function script(node, entry) {
  if ([node, entry].some(s => /[\r\n]/.test(s))) throw Error("Invalid command path");
  if (!win) return "#!/bin/sh\nexec " + quote(node) + " " + quote(entry) + ' "$@"\n';
  // cmd parses .cmd sources in the active console code page. Keep the launcher
  // ASCII even for CJK paths without changing the user's code page.
  const url = pathToFileURL(entry).href.replaceAll("'", "%27");
  const code = "const u='" + url + "';process.argv.splice(1,0,require('node:url').fileURLToPath(u));import(u)";
  const exe = /^[\x20-\x7e]+$/.test(node) ? batch(node) : "node.exe";
  return "@echo off\r\nsetlocal DisableDelayedExpansion\r\n" + exe + " -e " + batch(code) + " -- %*\r\n";
}
function owns() {
  if (!inspect(target)?.isFile() || !inspect(receipt)?.isFile()) return false;
  try {
    const old = JSON.parse(readFileSync(receipt, "utf8"));
    return old.id === stem && readFileSync(target, "utf8") === script(old.node, old.entry);
  } catch { return false; }
}
function update(file, data, mode) {
  const temp = file + "." + randomUUID();
  writeFileSync(temp, data, { flag: "wx", mode });
  try { renameSync(temp, file); } finally { rmSync(temp, { force: true }); }
}
function install() {
  const names = win ? [name, stem + ".exe", stem + ".com", stem + ".ps1", stem + ".bat"] : [name];
  const paths = (process.env.PATH ?? "").split(path.delimiter).map(p => p.replace(/^"|"$/g, "")).filter(p => path.isAbsolute(p));
  const managed = owns();
  for (const dir of [bin, ...paths]) {
    for (const cmd of names) {
      const candidate = path.join(dir, cmd);
      if (managed && !path.relative(target, candidate)) continue;
      if (inspect(candidate)) return { status: "preserved", path: candidate, hint: "已保留同名命令。可直接执行 node " + JSON.stringify(main) };
    }
  }
  if (!managed && inspect(receipt)) return { status: "preserved", path: receipt, hint: "已有其他安装记录，未更改命令。" };
  const launch = script(process.execPath, main);
  const record = JSON.stringify({ id: stem, node: process.execPath, entry: main }) + "\n";
  let status = "installed";
  if (managed) {
    if (readFileSync(target, "utf8") === launch) status = "unchanged";
    else {
      update(target, launch, 0o755);
      update(receipt, record, 0o600);
    }
  } else {
    mkdirSync(bin, { recursive: true });
    writeFileSync(target, launch, { flag: "wx", mode: 0o755 });
    writeFileSync(receipt, record, { flag: "wx", mode: 0o600 });
  }
  return { status, path: target, hint: paths.some(dir => !path.relative(dir, bin)) ? stem + " --help" : "命令目录未加入 PATH，请使用完整路径 " + target };
}
if (!existsSync(main)) throw Error("命令文件缺失 " + main);
console.log(JSON.stringify(install()));
