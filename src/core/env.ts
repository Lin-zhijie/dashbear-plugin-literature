/**
 * 运行时环境变量读取。
 *
 * 约定：文献台插件自己的环境变量优先；同时保留旧的 DASHBEAR_ 前缀作为向后兼容别名，
 * 保证既有部署在迁移到独立目录后仍可继续使用原配置。
 */

/** Crossref / OpenAlex polite pool 联系邮箱。 */
export function crossrefMailto(): string | undefined {
  return process.env.DASHBEAR_LITERATURE_CROSSREF_MAILTO ?? process.env.DASHBEAR_CROSSREF_MAILTO;
}
