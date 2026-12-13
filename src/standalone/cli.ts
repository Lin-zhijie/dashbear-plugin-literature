#!/usr/bin/env node
import { execFile } from "node:child_process";
import path from "node:path";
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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const running = await startLiteratureStandaloneServer({
    ...(args.config ? { configPath: args.config } : {}),
    ...(args.root ? { defaultWorkspace: args.root } : {}),
    ...(args.port !== undefined ? { port: args.port } : {}),
  });

  console.error(`DashBear literature kernel listening`);
  console.error(`  Showcase UI : ${running.uiUrl}`);
  console.error(`  MCP Endpoint: ${running.endpoint}`);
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
