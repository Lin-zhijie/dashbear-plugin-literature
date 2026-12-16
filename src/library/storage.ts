import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { assertInside } from "../core/filesystem.js";

export const digest = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export const json = (obj: unknown) => JSON.stringify(obj, null, 2) + "\n";
export function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}
export async function readOptional(target: string) {
  try {
    return await fs.readFile(target, "utf8");
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}
export function segment(s: string) {
  if (
    !s ||
    s.length > 150 ||
    /[<>:"/\\|?*\x00-\x1f]|[. ]$|^(con|nul|aux|prn|lpt\d|com\d)(\.|$)/i.test(
      s,
    ) ||
    s.startsWith(".")
  )
    throw new Error("无效目录名 " + s);
  return s;
}

// Never follow a junction or symlink below the chosen workspace.
export async function within(root: string, ...parts: string[]) {
  const target = assertInside(root, path.resolve(root, ...parts));
  let cursor = root;
  for (const name of path.relative(root, target).split(path.sep)) {
    cursor = path.join(cursor, name);
    const stat = await fs.lstat(cursor).catch((e) => {
      if (!missing(e)) throw e;
    });
    if (!stat) break;
    if (stat.isSymbolicLink())
      throw new Error("不通过链接读写论文库 " + cursor);
  }
  return target;
}
export async function atomic(
  file: string,
  content: string,
  previous: string | null,
) {
  if (previous === content) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, content, { flag: "wx" });
    if (previous === null) {
      await fs.link(temp, file);
    } else {
      if ((await readOptional(file)) !== previous)
        throw new Error("文件已变化，请重新读取 " + file);
      await fs.rename(temp, file);
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export async function locked<T>(
  root: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lib = await within(root, "literature");
  await fs.mkdir(lib, { recursive: true });
  const file = path.join(lib, ".library.lock");
  for (let i = 0; i < 150; i++) {
    try {
      await fs.writeFile(file, json({ pid: process.pid, time: Date.now() }), {
        flag: "wx",
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await sleep(60);
      continue;
    }
    try {
      return await fn();
    } finally {
      await fs.unlink(file);
    }
  }
  throw new Error("论文库繁忙，请核对写入进程与残留锁 " + file);
}
