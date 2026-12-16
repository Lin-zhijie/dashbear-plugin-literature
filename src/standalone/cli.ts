#!/usr/bin/env node
import { execFile } from "node:child_process";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { defaultLiteratureConfigPath } from "./config.js";
import { LITERATURE_MANIFEST } from "../manifest.js";
import { startLiteratureStandaloneServer } from "./server.js";

function parseArgs(argv: string[]): { root?: string; port?: number; config?: string; open: boolean } {
  let root: string | undefined;
  let port: number | undefined;
  let config: string | undefined;
  let open = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" && argv[i + 1]) {
      root = path.resolve(argv[++i]!);
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) port = parsed;
    } else if (arg === "--config" && argv[i + 1]) {
      config = path.resolve(argv[++i]!);
    } else if (arg === "--open") {
      open = true;
    }
  }
  return {
    ...(root ? { root } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(config ? { config } : {}),
    open,
  };
}

function openBrowser(url: string): void {
  if (process.platform === "win32") {
    execFile("cmd.exe", ["/c", "start", "", url], { windowsHide: true });
  } else {
    execFile(process.platform === "darwin" ? "open" : "xdg-open", [url]);
  }
}

// A second desktop launch should reopen the existing standalone workspace.
async function reopenDesktop(configPath: string): Promise<boolean> {
  try {
    const config = JSON.parse((await readFile(configPath, "utf8")).replace(/^\uFEFF/, ""));
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) return false;
    const base = "http://127.0.0.1:" + config.port + "/";
    const response = await fetch(base + "api/state?view=library", {
      redirect: "error", signal: AbortSignal.timeout(1600),
    });
    if (!response.ok) return false;
    const state = await response.json() as { name?: string; configPath?: string };
    if (state.name !== LITERATURE_MANIFEST.standaloneName || state.configPath !== configPath) return false;
    openBrowser(base);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.open && !args.root && args.port === undefined &&
      await reopenDesktop(args.config ?? defaultLiteratureConfigPath())) return;
  const running = await startLiteratureStandaloneServer({
    ...(args.config ? { configPath: args.config } : {}),
    ...(args.root ? { defaultWorkspace: args.root } : {}),
    ...(args.port !== undefined ? { port: args.port } : {}),
  });

  console.error(`DashBear literature kernel listening`);
  console.error(`  Showcase UI : ${running.uiUrl}`);
  console.error("  CLI  dashbear-literature --help");
  console.error(`  Workspace   : ${running.config.activeWorkspace}`);
  console.error(`  Config      : ${running.config.configPath}`);

  if (args.open) {
    openBrowser(running.uiUrl);
  }

  const shutdown = async (signal: string) => {
    console.error(`DashBear literature kernel received ${signal}; shutting down`);
    await running.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
