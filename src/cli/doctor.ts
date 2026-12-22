import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, createReadStream } from "node:fs";
import { access, lstat, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { executable, pairedCli } from "./entry.js";

// 只解析外部命令。遇到相对目录、网络共享或脚本遮挡时不能声称后面的 EXE 就是默认入口。
export async function defaultCli(search = process.env.PATH ?? "") {
  if (!search) return { status: "missing" } as const;
  const win = process.platform === "win32";
  const names = win ? [".ps1", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")]
    .filter(ext => /^\.\w+$/.test(ext)).map(ext => "dashbear-literature" + ext.toLowerCase()) : [executable];
  for (const part of search.split(path.delimiter)) {
    const dir = win ? part.replace(/^"(.*)"$/, "$1") : part;
    if (!dir && win) continue;
    if (!path.isAbsolute(dir) || (win && !/^[a-z]:[\\/]/i.test(dir)))
      return { status: "unverified", reason: "PATH 含相对或非本地目录" } as const;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        if (!(await stat(file)).isFile()) continue;
        if (!win) await access(file, constants.X_OK);
        if (name !== executable || path.relative(process.cwd(), dir) === "" ||
            path.relative(process.cwd(), path.dirname(await realpath(file))) === "")
          return { status: "unverified", path: file, reason: "跳过脚本或当前工作目录中的程序" } as const;
        return { status: "found", path: file } as const;
      } catch (e) {
        if (!["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? ""))
          return { status: "unverified", path: file, reason: "无法确认可执行权限" } as const;
      }
    }
  }
  return { status: "missing" } as const;
}

const hash = () => createHash("sha256");
async function digest(file: string) {
  const state = hash();
  for await (const chunk of createReadStream(file)) state.update(chunk);
  return state.digest("hex");
}

// 回执只认安装脚本的固定位置，不接受 PATH 任意目录自带的同名回执。
async function managed(file: string, sha256: string) {
  const target = path.join(homedir(), ".local", "bin", executable);
  if (path.relative(target, file) || !(await lstat(file)).isFile() ||
      path.relative(target, await realpath(file))) return false;
  const receipt = target + ".dashbear-sha256";
  const info = await lstat(receipt).catch(() => null);
  return info?.isFile() && info.size === 64 && (await readFile(receipt, "utf8")) === sha256;
}

const commands = z.array(z.object({
  command: z.string().regex(/^[a-z][a-z_]*( [a-z][a-z_]*)?$/),
  flags: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean(), requiredWhen: z.string().optional() })),
})).min(1);
type Commands = z.infer<typeof commands>;

function describe(rows: Commands, version: string, file: string, sha256: string) {
  const names = rows.map(row => row.command).sort();
  if (new Set(names).size !== rows.length) throw Error("重复命令");
  const signatures = rows.map(row => [row.command,
    row.flags.map(f => [f.name, f.type, f.required, f.requiredWhen]).sort()]).sort();
  return { path: file, sha256, version, count: names.length, commands: names,
    signature: hash().update(JSON.stringify(signatures)).digest("hex") };
}

/** 仅用两个只读开关，绝不递归调用 doctor。子进程不继承凭证、Node 注入参数或项目工作目录。 */
async function probe(file: string, sha256: string, node: boolean) {
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(node ? process.execPath : file, node ? [file, ...args] : args, {
      encoding: "utf8", windowsHide: true, timeout: 4000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
      cwd: path.dirname(file), env: { SystemRoot: process.env.SystemRoot, DASHBEAR_LITERATURE_PROBE: "1" },
    });
    return JSON.parse(stdout);
  };
  const help = await run("--help", "--json");
  const version = await run("--version");
  if (!help.ok || !version.ok || help.catalog?.schemaVersion !== 1) throw Error("无有效命令表");
  return describe(commands.parse(help.catalog.commands), z.string().min(1).parse(version.version), file, sha256);
}

export async function diagnoseCli(rows: Commands, version: string) {
  const cli = pairedCli();
  if (process.env.DASHBEAR_LITERATURE_PROBE || !cli.path)
    return { cli, status: "unverified", reason: "探测被禁止或缺少配套入口" };
  let paired: ReturnType<typeof describe> | undefined;
  let system: Awaited<ReturnType<typeof defaultCli>> | undefined;
  try {
    // 从脚本运行时，旁边的打包产物可能与正在执行的代码不同，必须单独核查。
    const sha = await digest(cli.path);
    paired = path.relative(cli.path, process.argv[1] ?? process.execPath) === "" ||
      path.relative(cli.path, process.execPath) === ""
      ? describe(rows, version, cli.path, sha)
      : await probe(cli.path, sha, cli.kind === "node");
    system = await defaultCli();
    if (system.status !== "found") return { cli, paired, system, status: system.status };
    const file = system.path;
    const other = path.relative(file, cli.path) === "" ? sha : await digest(file);
    const identical = cli.kind === "native" && sha === other;
    if (!identical && !await managed(file, other))
      return { cli, paired, system: { path: file, sha256: other }, status: "unverified",
        reason: "默认程序与配套程序摘要不同，且无法核实安装回执，未启动" };
    const actual = identical ? { ...paired, path: file } : await probe(file, other, false);
    const missing = paired.commands.filter(name => !actual.commands.includes(name));
    const names = new Set(paired.commands);
    const extra = actual.commands.filter(name => !names.has(name));
    return { cli, paired, system: actual, missing, extra, identical,
      ...(actual.signature !== paired.signature && { reason: "PATH 与配套 CLI 的命令或选项不同，请使用 cli.help 和 cli.doctor 中的绝对入口。" }),
      status: actual.signature === paired.signature ? "match" : "different" };
  } catch {
    return { cli, paired, system, status: "failed", reason: "读取、超时或命令表校验失败，无法确认一致性" };
  }
}
