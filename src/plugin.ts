import { literatureOperations } from "./mcp/literature-tools.js";
import { LiteratureService } from "./application/literature-service.js";
import { handleLiteratureBridgeAction } from "./bridge/actions.js";
import { checkLiteratureRuntime } from "./core/runtime-check.js";
import { LiteratureGuidanceProvider } from "./guidance/literature-guidance.js";
import { LITERATURE_MANIFEST } from "./manifest.js";
import type {
  DashBearPlugin,
  PluginMode,
  PluginManifest,
  WorkspaceScope,
} from "./types/plugin-contract.js";

export interface CreateLiteraturePluginOptions {
  /** 注册清单；缺省使用内置清单（独立小核 /api/state 使用）。 */
  manifest?: PluginManifest;
}

export function createLiteraturePlugin(
  options: CreateLiteraturePluginOptions = {},
): DashBearPlugin {
  return {
    manifest: options.manifest ?? LITERATURE_MANIFEST,
    registerMcpTools(server, context, caller) {
      // Only the embedded bootstrap is exposed to the host.
      const guide = literatureOperations({
        caller,
        mode: context.mode,
        traceSink: context.traceSink,
        service: new LiteratureService({ mode: context.mode }),
      }).get("get_guidance")!;
      server.registerTool(
        "literature_get_guidance",
        {
          title: guide.title,
          description: guide.description,
          inputSchema: guide.schema,
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        async (input) => {
          const data = await guide.execute(input);
          return {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
          };
        },
      );
    },
    async getGuidanceSnapshot(mode: PluginMode = "embedded") {
      return new LiteratureGuidanceProvider().snapshot(mode);
    },
    async handleBridgeAction(
      scope: WorkspaceScope,
      action: string,
      payload: unknown,
    ) {
      return handleLiteratureBridgeAction(scope, action, payload, "embedded");
    },
    async checkRuntime() {
      return checkLiteratureRuntime();
    },
  };
}
