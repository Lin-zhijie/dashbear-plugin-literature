import fs from "node:fs/promises";
import path from "node:path";
import type { LiteratureCorpusScan as Scan } from "../domain/literature-corpus.js";
import { editGroups, findGroup, type loadGroups, type Group, type groupEdit } from "./groups.js";
import { missing, segment, within } from "./storage.js";

type Manual = Extract<Group, { kind: "manual" }>;
type Paper = Scan["entries"][number];

export function folderOf(groups: Group[], group: Group): string {
  if (group.kind !== "manual") throw new Error("智能组没有实体目录");
  const parent = group.parentId
    ? folderOf(groups, findGroup(groups, group.parentId)) + "/"
    : "";
  return parent + segment(group.name);
}

export function folderParts(folder: string, scan: Scan) {
  const parts = folder.split("/").map(segment);
  const prefix = ("literature/papers/" + folder + "/").toLowerCase();
  if (
    scan.entries.some(
      (p) => !p.looseFile && prefix.startsWith(p.directory.toLowerCase() + "/"),
    )
  )
    throw new Error("不能在论文目录内创建分组");
  return parts;
}

async function statIfPresent(file: string) {
  return fs.lstat(file).then(
    (stat) => stat,
    (e) => {
      if (missing(e)) return undefined;
      throw e;
    },
  );
}

// All changes run under the library writer lock. Undo completed moves if a later operation fails.
export async function withFolders<T>(
  root: string,
  scan: Scan,
  work: (io: {
    resolve: (...parts: string[]) => Promise<string>;
    move: (from: string, to: string) => Promise<void>;
    ensure: (folder: string) => Promise<string>;
    place: (p: Paper, folder: string) => Promise<void>;
  }) => Promise<T>,
) {
  const undo: (() => Promise<void>)[] = [];
  function operations() {
    const resolve = (...parts: string[]) =>
      within(root, "literature", "papers", ...parts);
    async function move(from: string, to: string) {
      if (from === to) return;
      if (await statIfPresent(to)) throw new Error("目标已存在，未覆盖 " + to);
      await fs.rename(from, to);
      undo.push(async () => {
        if (await statIfPresent(from))
          throw new Error("原位置已被占用 " + from);
        await fs.rename(to, from);
      });
    }
    async function ensure(folder: string) {
      let dir = await resolve();
      await fs.mkdir(dir, { recursive: true });
      if (folder)
        for (const name of folderParts(folder, scan)) {
          dir = await within(dir, name);
          const existing = await statIfPresent(dir);
          if (existing && !existing.isDirectory())
            throw new Error("目标不是目录 " + dir);
          if (!existing) {
            await fs.mkdir(dir);
            const created = dir;
            undo.push(() => fs.rmdir(created));
          }
        }
      return dir;
    }
    async function place(p: Paper, folder: string) {
      const dir = await ensure(folder);
      const name = p.looseFile ?? segment(p.key);
      const src = await within(
        root,
        p.directory,
        ...(p.looseFile ? [p.looseFile] : []),
      );
      const dest = await within(dir, name);
      if (p.looseFile === "paper.pdf" && folder)
        throw new Error("请先整理 paper.pdf 再移动");
      await move(src, dest);
      const previous = { group: p.group, directory: p.directory };
      undo.push(async () => {
        Object.assign(p, previous);
      });
      p.group = folder || null;
      p.directory = path
        .relative(root, p.looseFile ? dir : dest)
        .split(path.sep)
        .join("/");
    }
    return { resolve, move, ensure, place };
  }
  try {
    return await work(operations());
  } catch (error) {
    const errors: unknown[] = [];
    for (const reverse of undo.reverse())
      await reverse().catch((e) => errors.push(e));
    if (errors.length)
      throw new Error(
        String(error) + "，部分路径需手动恢复 " + errors.join(", "),
      );
    throw error;
  }
}

export async function applyGroupFolders(
  root: string,
  scan: Scan,
  groups: Group[],
  g: Manual,
  cmd: ReturnType<typeof groupEdit.parse>,
  save: () => Promise<void>,
) {
  const before = g.folder;
  await withFolders(root, scan, async (io) => {
    const folder = folderOf(groups, g);
    const parent = folder.split("/").slice(0, -1).join("/");
    if (cmd.action === "delete") {
      if (before) {
        const src = await io.resolve(...folderParts(before, scan));
        const dest = await io.ensure(parent);
        for (const item of await fs.readdir(src, { withFileTypes: true })) {
          if (item.isSymbolicLink()) throw new Error("请先移出目录链接");
          await io.move(
            await within(src, item.name),
            await within(dest, item.name),
          );
        }
        await fs.rmdir(src);
        try {
          updatePrefix(before, parent);
          await save();
        } catch (error) {
          await fs.mkdir(src);
          throw error;
        }
      } else await save();
      return;
    }
    if (before && before !== folder) {
      await io.ensure(parent);
      await io.move(
        await io.resolve(...folderParts(before, scan)),
        await io.resolve(...folderParts(folder, scan)),
      );
      updatePrefix(before, folder);
    } else if (!before) {
      await io.ensure(folder);
      g.folder = folder;
    }
    if (["add", "remove", "relocate"].includes(cmd.action)) {
      const keys = new Set(cmd.keys);
      for (const p of scan.entries) {
        if (!keys.has(p.key)) continue;
        if (
          scan.issues.some((i) => i.key === p.key && i.kind === "duplicate_key")
        )
          throw new Error("论文 key 重复 " + p.key);
        if (cmd.action === "remove") {
          if (p.group === folder) await io.place(p, "");
        } else if (!p.group || cmd.action === "relocate") {
          const old = groups.find(
            (h) => h.kind === "manual" && h.folder === p.group,
          );
          if (old?.kind === "manual" && old !== g)
            old.members = old.members.filter((k) => k !== p.key);
          await io.place(p, folder);
        }
      }
    }
    await save();
  });

  function updatePrefix(old: string, next: string) {
    function change(value: string) {
      if (value === old) return next;
      if (!value.startsWith(old + "/")) return value;
      return (next ? next + "/" : "") + value.slice(old.length + 1);
    }
    for (const h of groups)
      if (h.kind === "manual" && h.folder) h.folder = change(h.folder);
    for (const p of scan.entries)
      if (p.group) p.group = change(p.group) || null;
  }
}

/** 入库前统一解析普通组。预览只在内存校验，正式登记须在入库写锁内。 */
export async function prepareGroups(root: string, scan: Scan, book: Awaited<ReturnType<typeof loadGroups>>,
  tokens: string[], create: boolean, preview = false) {
  const { groups } = book;
  const selected: Manual[] = [];
  const ensure = new Set<string>();
  for (const token of tokens) {
    let current: Group | undefined;
    if (groups.some(g => g.id === token || g.name === token || (g.kind === "manual" && g.folder === token))) {
      current = findGroup(groups, token);
    } else {
      if (!create) throw new Error("未找到组 " + token + "，创建请显式传 --create-group");
      for (const name of folderParts(token, scan)) {
        const parent: string | undefined = current?.id;
        current = groups.find(g => g.parentId === parent && g.name === name)
          ?? editGroups(groups, scan.entries, { action: "create", parent, name });
        if (current.kind !== "manual") throw new Error("不能归入智能组或在其下建组");
        if (!current.folder) {
          current.folder = folderOf(groups, current);
          ensure.add(current.folder);
        }
      }
    }
    if (current?.kind !== "manual") throw new Error("只能手动加入普通组");
    if (!current.folder) {
      current.folder = folderOf(groups, current);
      ensure.add(current.folder);
    }
    selected.push(current);
  }
  if (!preview && selected.length) {
    await withFolders(root, scan, async io => {
      for (const folder of ensure) await io.ensure(folder);
      await book.save();
    });
    for (const name of ensure)
      if (!scan.groups.some(g => g.name === name)) scan.groups.push({ name, entries: 0 });
  }
  return selected;
}
