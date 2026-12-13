import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { LiteratureService, type LiteratureServiceOptions } from "./application/literature-service.js";
import { handleLiteratureBridgeAction } from "./bridge/actions.js";
import { checkLiteratureRuntime } from "./core/runtime-check.js";
import { LiteratureGuidanceProvider } from "./guidance/literature-guidance.js";
import { LITERATURE_MANIFEST } from "./manifest.js";
import { registerLiteratureTools } from "./mcp/literature-tools.js";
import type {
  DashBearPlugin,
  PluginCallerIdentity,
  PluginMode,
  PluginManifest,
  PluginRuntimeContext,
  WorkspaceScope,
} from "./types/plugin-contract.js";

export interface CreateLiteraturePluginOptions {
  service?: LiteratureService;
  serviceOptions?: LiteratureServiceOptions;
  /** 注册清单；缺省使用内置清单（独立小核 /api/state 使用）。 */
  manifest?: PluginManifest;
}

export function createLiteraturePlugin(options: CreateLiteraturePluginOptions = {}): DashBearPlugin {
  let cachedService: LiteratureService | undefined = options.service;

  function serviceForContext(context: PluginRuntimeContext): LiteratureService {
    if (cachedService) return cachedService;
    cachedService = new LiteratureService({
      ...options.serviceOptions,
      mode: context.mode,
      resolveScope: (input, caller) => context.resolveScope(input, caller),
      downloadRuntime: {
        profileRoot: path.join(context.runtimeDataDir, "literature", "browser-profile"),
        ...options.serviceOptions?.downloadRuntime,
      },
    });
    return cachedService;
  }

  return {
    manifest: options.manifest ?? LITERATURE_MANIFEST,
    registerMcpTools(server: McpServer, context: PluginRuntimeContext, caller: PluginCallerIdentity): void {
      const service = serviceForContext(context);
      registerLiteratureTools(server, {
        caller,
        service,
        traceSink: context.traceSink,
        mode: context.mode,
        resolveScope: (input, c) => context.resolveScope(input, c),
      });
    },
    async getGuidanceSnapshot(mode: PluginMode = "embedded") {
      return new LiteratureGuidanceProvider().snapshot(mode);
    },
    async handleBridgeAction(scope: WorkspaceScope, action: string, payload: unknown) {
      return handleLiteratureBridgeAction(scope, action, payload, "embedded");
    },
    async checkRuntime() {
      return checkLiteratureRuntime();
    },
  };
}
