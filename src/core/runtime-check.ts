import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { PluginRuntimeDependencyStatus } from "../types/plugin-contract.js";

const execFileAsync = promisify(execFile);

async function probeCommand(cmd: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, { timeout: 4_000, windowsHide: true });
    return { ok: true, output: `${stdout}${stderr}`.trim() };
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}

export async function checkLiteratureRuntime(): Promise<PluginRuntimeDependencyStatus[]> {
  const pythonCmd = process.platform === "win32" ? "python" : "python3";
  const py = await probeCommand(pythonCmd, ["--version"]);
  const playwright = py.ok
    ? await probeCommand(pythonCmd, ["-c", "import playwright; print('playwright ok')"])
    : { ok: false, output: "Python 不可用" };

  return [
    {
      id: "python",
      label: "Python 3（无头浏览器下载可选依赖）",
      available: py.ok,
      optional: true,
      detail: py.ok ? py.output : "未检测到 Python；纯 HTTP 检索/下载与语料管理仍完全可用",
    },
    {
      id: "playwright",
      label: "Playwright（出版商动态页 PDF 下载可选依赖）",
      available: playwright.ok,
      optional: true,
      detail: playwright.ok
        ? "已安装 Playwright，支持自动切换无头浏览器下载引擎"
        : "未检测到 Playwright；需要浏览器引擎的出版商页面将自动回退纯 HTTP 下载",
    },
  ];
}
