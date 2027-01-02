import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { quote } from "../application/next.js";
import { hostPrefix } from "./prefix.js";
import { commandNames } from "./catalog.js";

declare const PACKED_GUIDES: Record<string, string> | undefined;

export const executable = process.platform === "win32" ? "dashbear-literature.exe" : "dashbear-literature";
export const cliAccessSchema = z.object({
  kind: z.enum(["host", "native", "node", "missing"]),
  shell: z.enum(["PowerShell", "sh"]),
  path: z.string().optional(),
  bootstrap: z.string().optional(),
  help: z.string().optional(),
  doctor: z.string().optional(),
  commands: z.array(z.string()),
  hint: z.string(),
});

function modified(file: string, execute = false) {
  try {
    accessSync(file, execute ? constants.X_OK : constants.R_OK);
    const stat = statSync(file);
    return stat.isFile() ? stat.mtimeMs : undefined;
  } catch { return undefined; }
}

function access(prefix: string, expert: boolean) {
  return {
    commands: commandNames(expert),
    bootstrap: prefix + " guide bootstrap --json",
    help: prefix + " --help --json",
    hint: prefix === hostPrefix
      ? `用 dashbear tool literature_get_guidance - 读专题，标准输入传入 {"entryId":"<ID>"}。首次使用或版本变化时用 cli.help 核对命令目录与示例，按需查子命令 --help 或 ${hostPrefix} schema library triage --json。勿混用 PATH 中的同名独立程序。`
      : "首次使用或版本变化时用 cli.help 查看同版完整目录、选项和示例。按需查子命令 --help 或 schema（如 schema library triage）。示例中的 dashbear-literature 请换成 cli.help 中的配套前缀。PATH 同名程序即使版本号相同也可能缺少命令，勿混用。",
  };
}

export function hostCli(expert: boolean): z.infer<typeof cliAccessSchema> {
  return {
    kind: "host", shell: process.platform === "win32" ? "PowerShell" : "sh",
    ...access(hostPrefix, expert),
    ...(!expert && { doctor: hostPrefix + " doctor --json" }),
  };
}

// 注册 MCP 的进程与执行命令的会话隔离。宿主在后者中绑定插件的 npm bin 入口。
export function sessionCli(): z.infer<typeof cliAccessSchema> {
  const windows = process.platform === "win32";
  const prefix = windows ? 'node "$env:DASHBEAR_EXPERT_CLI"' : 'node "$DASHBEAR_EXPERT_CLI"';
  return { kind: "node", shell: windows ? "PowerShell" : "sh", ...access(prefix, true) };
}

/** 只找模块自己的发布目录。SEA 和打包的 CJS 没有真实的 import.meta.url。 */
export function pairedCli(directory?: string, expert = false): z.infer<typeof cliAccessSchema> {
  const windows = process.platform === "win32";
  const shell = windows ? "PowerShell" : "sh";
  let file: string | undefined;
  let native = false;
  if (!directory && typeof PACKED_GUIDES !== "undefined") {
    native = isSea();
    file = native ? process.execPath : __filename;
  } else {
    const dir = directory ?? fileURLToPath(new URL("../../dist/cli/", import.meta.url));
    const binary = path.join(dir, executable);
    const main = path.join(dir, "main.js");
    const bundle = path.join(dir, "dashbear-literature.cjs");
    // 仅重建 server 后可能还留有上一次的 EXE。优先选本轮产物，能力由 doctor 复查。
    const js = (modified(main) ?? -1) > (modified(bundle) ?? -1) ? main : bundle;
    const stamp = modified(binary, true);
    native = stamp !== undefined && stamp >= (modified(js) ?? -1);
    file = native ? binary : modified(js) !== undefined ? js : undefined;
  }
  if (!file || modified(file, native) === undefined)
    return { kind: "missing", shell, commands: commandNames(expert), hint: "未找到可用的配套程序或编译脚本，请检查插件构建产物。未验证 PATH 中的同名命令。" };
  const prefix = (windows ? "& " : "") + (native ? "" : quote(process.execPath) + " ") + quote(file);
  return {
    kind: native ? "native" : "node", shell, path: file,
    ...access(prefix, expert),
    ...(!expert && { doctor: prefix + " doctor --json" }),
  };
}
