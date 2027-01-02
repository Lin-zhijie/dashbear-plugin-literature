// 前缀只用于显示命令。是否为专家仍由原有的会话检查决定。
export const hostPrefix = "dashbear plugin literature";
export const cliPrefix = process.env.DASHBEAR_CLI_PREFIX === hostPrefix
  ? hostPrefix
  : "dashbear-literature";

// 只渲染出厂指导与示例，保留用户覆写和原始资料。
export function hostCommands(text: string) {
  return text.replace(/\bdashbear-literature(?=[ \t])/g, hostPrefix);
}
