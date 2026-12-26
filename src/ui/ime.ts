/**
 * 中文输入法（IME）组合态回车守卫。
 *
 * 组合期间的 Enter 只用于确认候选字，不能触发提交、清空或失焦；
 * 部分输入法在组合结束时才补发 keydown，此时 keyCode 为 229，同样不能当作回车。
 * 其余按键交给调用方：只有「未组合、无修饰键、非长按重复」的 Enter 才算确认。
 *
 * React 的合成键盘事件不暴露 isComposing，必须同时读取 nativeEvent；
 * 原生监听（window/document）没有 nativeEvent，直接读事件本身即可。
 */
type NativeLike = { isComposing?: boolean | undefined; keyCode?: number | undefined };
type KeyLike = {
  key: string;
  keyCode: number;
  isComposing?: boolean | undefined;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  repeat: boolean;
  nativeEvent?: NativeLike | undefined;
};

export function isImeComposing(event: Pick<KeyLike, "keyCode" | "isComposing" | "nativeEvent">): boolean {
  const native = event.nativeEvent;
  return Boolean(event.isComposing || native?.isComposing) || event.keyCode === 229 || native?.keyCode === 229;
}

/** 这次 Enter 是否应由界面处理（true 时调用方应先 preventDefault 再执行动作）。 */
export function isConfirmEnter(event: KeyLike): boolean {
  if (event.key !== "Enter") return false;
  if (isImeComposing(event)) return false;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  return !event.repeat;
}
