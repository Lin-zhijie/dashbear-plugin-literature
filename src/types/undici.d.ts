/**
 * 可选运行时依赖 `undici` 的最小类型声明。
 *
 * `undici` 只在使用系统代理下载时按需动态加载（见 src/core/literature-download.ts
 * 的 createSystemProxiedFetch）；加载失败会静默回退到原生 fetch。因此本仓库不把它
 * 列为硬依赖，只在此声明实际用到的接口面。
 */
declare module "undici" {
  export class ProxyAgent {
    constructor(uri: string | URL | { uri: string });
    close(): Promise<void>;
  }
}
