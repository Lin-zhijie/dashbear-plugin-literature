import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { quote } from "../application/next.js";

declare const PACKED_GUIDES: Record<string, string> | undefined;

export const executable = process.platform === "win32" ? "dashbear-literature.exe" : "dashbear-literature";
export const cliAccessSchema = z.object({
  kind: z.enum(["native", "node", "missing"]),
  shell: z.enum(["PowerShell", "sh"]),
  path: z.string().optional(),
  bootstrap: z.string().optional(),
  help: z.string().optional(),
  doctor: z.string().optional(),
  hint: z.string(),
});

function modified(file: string, execute = false) {
  try {
    accessSync(file, execute ? constants.X_OK : constants.R_OK);
    const stat = statSync(file);
    return stat.isFile() ? stat.mtimeMs : undefined;
  } catch { return undefined; }
}

/** 只找模块自己的发布目录。SEA 和打包的 CJS 没有真实的 import.meta.url。 */
export function pairedCli(directory?: string): z.infer<typeof cliAccessSchema> {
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
    return { kind: "missing", shell, hint: "未找到可用的配套程序或编译脚本，请检查插件构建产物。未验证 PATH 中的同名命令。" };
  const prefix = (windows ? "& " : "") + (native ? "" : quote(process.execPath) + " ") + quote(file);
  return {
    kind: native ? "native" : "node", shell, path: file,
    bootstrap: prefix + " guide bootstrap --json",
    help: prefix + " library triage --help", doctor: prefix + " doctor --json",
    hint: "示例中的 dashbear-literature 请用上述绝对调用前缀。先核对命令表，分组不能代替分诊。",
  };
}
