import { imageLoader } from "@dashbear/document-kit";
import type { PluginHostBridge } from "../types/plugin-contract.js";

// All document references use workspace coordinates. Writes still use the
// original literature bridge and never acquire workspace-wide permissions.
export function documentPath(relativePath: string) {
  const path = relativePath.replaceAll("\\", "/");
  return path.startsWith("literature/") ? path : "literature/" + path;
}

export function literatureImages(bridge: Pick<PluginHostBridge, "resolveAssetUrl" | "resolveWorkspaceImageUrl">) {
  return imageLoader(relativePath => {
    if (!/\.(?:png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(relativePath)) throw Error("不支持的图片格式");
    if (bridge.resolveWorkspaceImageUrl) return bridge.resolveWorkspaceImageUrl(relativePath);
    if (!relativePath.startsWith("literature/")) throw Error("当前宿主不支持课题图片");
    return bridge.resolveAssetUrl(relativePath);
  });
}
