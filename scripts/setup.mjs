import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
const shortcuts = win && !process.argv.includes("--no-shortcuts");
const [major, minor] = process.versions.node.split(".").map(Number);
if (!win && process.platform !== "linux") throw Error("Supported platforms: Windows and Linux");
if (major < 22 || (major === 22 && minor < 12)) throw Error("Install Node.js 24 with npm first.");
process.chdir(root);

function run(command, ...args) {
  console.log(">", command, ...args);
  execFileSync(command, args, { stdio: "inherit", windowsHide: true });
}
function npm(...args) {
  // All arguments are fixed by this installer. No paths or user input go through cmd.
  if (win) run("cmd.exe", "/d", "/c", "npm.cmd", ...args);
  else run("npm", ...args);
}
const node = (...args) => run(process.execPath, ...args);
npm("--version");
// npm ci removes node_modules. On upgrades, keep in-use binaries and the lockfile.
npm(...(existsSync("node_modules") ? ["install", "--no-save"] : ["ci"]), "--include=dev", "--prefer-offline", "--no-audit", "--no-fund");
npm("run", "build");
if (process.env.DASHBEAR_DEV_PROFILE) {
  console.log("开发版插件已构建。开发目录内可运行 node dist/cli/main.js --help。");
  process.exit(0);
}
node("scripts/pack-cli.mjs");
node("scripts/install-cli.mjs");
const bin = path.join(homedir(), ".local", "bin");
run(path.join(bin, "dashbear-literature" + (win ? ".exe" : "")), "--help");
if (shortcuts) {
  run("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
    path.join(root, "scripts/install-desktop-shortcut.ps1"), "-NodePath", process.execPath);
}
if (!process.env.PATH?.split(path.delimiter).includes(bin)) console.log("Add this directory to your user PATH:", bin);
console.log("Ready. Start with: npm run desktop");
