import { attention, triageValues } from "../core/attention.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  LiteratureCorpusEntry as Paper,
  LiteratureCorpusScan as Scan,
} from "../domain/literature-corpus.js";
import { atomic, digest, json, readOptional, within } from "./storage.js";

const condition = z
  .strictObject({
    inGroup: z.string().optional(),
    reading: z.enum(triageValues).optional(),
    hasPdf: z.boolean().optional(),
    hasAiReport: z.boolean().optional(),
    hasHumanReport: z.boolean().optional(),
    identity: z.string().optional(),
    keyword: z.string().trim().min(1).optional(),
    category: z.string().optional(),
    round: z.number().int().positive().optional(),
    yearFrom: z.number().int().optional(),
    recentYears: z.number().int().positive().optional(),
  })
  .refine((o) => Object.keys(o).length > 0, "筛选条件不能为空");
const rule = z.array(condition).min(1);
const fields = {
  id: z.string().min(1),
  name: z.string().trim().min(1).max(255),
  parentId: z.string().optional(),
};
const group = z.discriminatedUnion("kind", [
  z.object({
    ...fields,
    kind: z.literal("manual"),
    folder: z.string().optional(),
    members: z.array(z.string()),
    pendingMembers: z.array(z.string()).optional(),
    aliases: z.array(z.string()).default([]),
    auto: rule.optional(),
  }),
  z.object({ ...fields, kind: z.literal("smart"), all: rule }),
]);
const book = z.object({ schemaVersion: z.literal(1), groups: z.array(group) });
export type Group = z.infer<typeof group>;
export const groupEdit = z.object({
  action: z.enum([
    "create",
    "rename",
    "move",
    "add",
    "relocate",
    "remove",
    "delete",
    "update",
  ]),
  id: z.string().optional(),
  name: fields.name.optional(),
  parent: z.string().optional(),
  keys: z.array(z.string()).default([]),
  ungrouped: z.boolean().optional(),
  round: z.number().int().positive().optional(),
  query: z.string().trim().min(1).optional(),
  aliases: z.array(z.string()).optional(),
  all: rule.optional(),
  auto: rule.nullable().optional(),
});
export function findGroup(groups: Group[], token: string) {
  const byId = groups.find((g) => g.id === token);
  if (byId) return byId;
  const matches = groups.filter(
    (g) => g.name === token || (g.kind === "manual" && g.folder === token),
  );
  if (matches.length > 1)
    throw new Error("同名分组，请使用完整路径或 ID " + token);
  const g = matches[0];
  if (!g) throw new Error("未找到组 " + token);
  return g;
}
function validate(groups: Group[]) {
  const names = new Set<string>(),
    ids = new Set<string>();
  for (const g of groups) {
    if (
      g.id === "ungrouped" ||
      (g.kind === "manual" &&
        !g.folder &&
        ["未分组", "ungrouped"].includes(g.name.toLowerCase()))
    )
      throw new Error("未分组为内置筛选");
    const scoped = JSON.stringify([
      g.parentId,
      g.kind,
      process.platform === "win32" ? g.name.toLowerCase() : g.name,
    ]);
    if (names.has(scoped) || ids.has(g.id))
      throw new Error("分组重复 " + g.name);
    names.add(scoped);
    ids.add(g.id);
    const seen = new Set([g.id]);
    let cursor: Group = g;
    while (cursor.parentId) {
      cursor = findGroup(groups, cursor.parentId);
      if (cursor.kind !== "manual" || seen.has(cursor.id))
        throw new Error("不能循环嵌套或在智能组下创建子组");
      seen.add(cursor.id);
    }
  }
}
export function projectGroups(raw: string | null, scan: Scan) {
  const stored = raw === null ? [] : book.parse(JSON.parse(raw)).groups;
  // Only supplemental memberships are persisted. Rebuild primary memberships on every scan.
  const folders = new Set(scan.groups.map((g) => g.name));
  const groups = stored.filter(
    (g) => g.kind !== "manual" || !g.folder || folders.has(g.folder),
  );
  // Restore the association only in its original group, never by title or loose filename.
  const available = new Set(scan.entries.filter(p => p.files.record && !p.looseFile).map(p => p.key));
  for (const issue of scan.issues)
    if (issue.kind === "duplicate_key" || issue.kind === "record_unreadable") available.delete(issue.key);
  for (const g of groups) {
    if (g.kind !== "manual" || !g.pendingMembers?.length) continue;
    g.members = [...new Set([...g.members, ...g.pendingMembers.filter(k => available.has(k))])];
    g.pendingMembers = g.pendingMembers.filter(k => !available.has(k));
    if (!g.pendingMembers.length) delete g.pendingMembers;
  }
  const byPath = new Map<string, Group>();
  const ids = new Set(groups.map((g) => g.id));
  const members = new Map<string, string[]>();
  for (const entry of scan.entries)
    if (entry.group) {
      if (!members.has(entry.group)) members.set(entry.group, []);
      members.get(entry.group)!.push(entry.key);
    }
  for (const { name: folder } of scan.groups) {
    const parts = folder.split("/");
    const name = parts.pop()!;
    const parentId = byPath.get(parts.join("/"))?.id;
    let g = groups.find(
      (g) =>
        g.kind === "manual" &&
        (g.folder === folder ||
          (!g.folder && g.name === name && g.parentId === parentId)),
    );
    if (!g) {
      // A renamed group keeps its ID. Its old path can be reused by a new folder.
      const base = "folder-" + digest(folder).slice(0, 12);
      let id = base,
        suffix = 1;
      while (ids.has(id)) id = base + "-" + suffix++;
      ids.add(id);
      g = { id, name, parentId, kind: "manual", aliases: [], members: [] };
      groups.push(g);
    }
    if (g.kind !== "manual") throw new Error("目录分组冲突");
    Object.assign(g, { folder, name, parentId });
    const direct = members.get(folder) ?? [];
    g.members = [...new Set([...g.members, ...direct])];
    byPath.set(folder, g);
  }
  for (const g of groups)
    if (g.parentId && !groups.some((p) => p.id === g.parentId))
      delete g.parentId;
  validate(groups);
  return groups;
}

export async function loadGroups(root: string, scan: Scan) {
  const target = await within(root, "literature", "groups.json");
  let raw = await readOptional(target);
  const groups = projectGroups(raw, scan);
  return {
    groups,
    source: raw,
    async save() {
      validate(groups);
      const primary = new Map(scan.entries.map((p) => [p.key, p.group]));
      const saved = groups.map((g) =>
        g.kind === "manual" && g.folder
          ? {
              ...g,
              members: g.members.filter((k) => primary.get(k) !== g.folder),
            }
          : g,
      );
      const next = json(book.parse({ schemaVersion: 1, groups: saved }));
      if (raw !== null && raw !== next) {
        const backup = await within(root, "literature", "groups.previous.json");
        await atomic(backup, raw, await readOptional(backup));
      }
      await atomic(target, next, raw);
      raw = next; // 同一写锁内，先登记目录再保存附加成员。
    },
  };
}
export function editGroups(groups: Group[], entries: Paper[], input: unknown) {
  const cmd = groupEdit.parse(input);
  const parent = cmd.parent ? findGroup(groups, cmd.parent).id : undefined;
  if (cmd.action === "create") {
    const common = {
      id: randomUUID(),
      name: fields.name.parse(cmd.name),
      parentId: parent,
    };
    const g = group.parse(
      cmd.all
        ? { ...common, kind: "smart", all: cmd.all }
        : {
            ...common,
            kind: "manual",
            members: [],
            aliases: cmd.aliases,
            auto: cmd.auto ?? undefined,
          },
    );
    groups.push(g);
    validate(groups);
    return g;
  }
  const g = findGroup(groups, cmd.id ?? "");
  switch (cmd.action) {
    case "delete":
      groups.splice(groups.indexOf(g), 1);
      for (const child of groups)
        if (child.parentId === g.id) child.parentId = g.parentId;
      break;
    case "rename":
      g.name = fields.name.parse(cmd.name);
      break;
    case "move":
      g.parentId = parent;
      break;
    case "update":
      if (g.kind === "smart") g.all = rule.parse(cmd.all);
      else {
        if (cmd.aliases) g.aliases = cmd.aliases;
        if (cmd.auto !== undefined) g.auto = cmd.auto ?? undefined;
      }
      break;
    default: {
      if (g.kind !== "manual" || !cmd.keys.length)
        throw new Error("请选择论文和普通组");
      const members = new Set(g.members),
        valid = new Set(entries.map((e) => e.key));
      for (const k of cmd.keys) {
        if (cmd.action !== "remove" && !valid.has(k))
          throw new Error("未知论文 " + k);
        if (cmd.action !== "remove") members.add(k);
        else members.delete(k);
      }
      g.members = [...members];
      if (cmd.action === "remove" && g.pendingMembers) {
        g.pendingMembers = g.pendingMembers.filter(k => !cmd.keys.includes(k));
        if (!g.pendingMembers.length) delete g.pendingMembers;
      }
    }
  }
  validate(groups);
  return g;
}
function keywords(p: Paper) {
  return [p.name, p.summary, p.group, ...p.keyInfo.keywords]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}
function matches(
  p: Paper,
  conditions: z.infer<typeof rule>,
  sets: Map<string, Set<string>>,
) {
  return conditions.every(
    (c) =>
      (c.inGroup === undefined || sets.get(c.inGroup)?.has(p.key)) &&
      (!c.reading || attention(p).triage === c.reading) &&
      (c.hasPdf === undefined || p.files.pdf === c.hasPdf) &&
      (c.hasAiReport === undefined || p.files.aiReport === c.hasAiReport) &&
      (c.hasHumanReport === undefined ||
        p.files.humanReport === c.hasHumanReport) &&
      (!c.identity || p.facts.identityStatus === c.identity) &&
      (!c.keyword || keywords(p).includes(c.keyword.toLowerCase())) &&
      (!c.category || p.category === c.category) &&
      (!c.round || p.provenance.surveyRound === c.round) &&
      (!c.yearFrom || (p.keyInfo.year ?? 0) >= c.yearFrom) &&
      (!c.recentYears ||
        (p.keyInfo.year ?? 0) > new Date().getFullYear() - c.recentYears),
  );
}
export function evaluate(groups: Group[], entries: Paper[], children = true) {
  const valid = new Set(entries.map((p) => p.key)),
    sets = new Map<string, Set<string>>();
  const loose = new Set(valid),
    warnings: string[] = [];
  const groupIssues: Array<
    { kind: "missing_group_member"; groupId: string; key: string } |
    { kind: "missing_group_reference"; groupId: string }
  > = [];
  for (const g of groups)
    if (g.kind === "manual") {
      const keys = new Set<string>();
      sets.set(g.id, keys);
      for (const k of g.members) {
        if (!valid.has(k)) {
          warnings.push(g.name + " 缺少 " + k);
          groupIssues.push({ kind: "missing_group_member", groupId: g.id, key: k });
        }
        else {
          keys.add(k);
          loose.delete(k);
        }
      }
    }
  if (children)
    for (const g of groups)
      if (g.kind === "manual") {
        let cursor: Group = g;
        while (cursor.parentId) {
          const parent = findGroup(groups, cursor.parentId);
          for (const k of sets.get(g.id)!) sets.get(parent.id)!.add(k);
          cursor = parent;
        }
      }
  const smart = new Map<string, Set<string>>();
  for (const g of groups) {
    const rules = g.kind === "smart" ? g.all : g.auto;
    if (rules?.some((c) => c.inGroup && !sets.has(c.inGroup))) {
      warnings.push(g.name + " 引用的普通组不存在");
      groupIssues.push({ kind: "missing_group_reference", groupId: g.id });
    }
    if (g.kind === "smart")
      smart.set(
        g.id,
        new Set(
          entries.filter((p) => matches(p, g.all, sets)).map((p) => p.key),
        ),
      );
  }
  for (const [id, keys] of smart) sets.set(id, keys);
  sets.set("ungrouped", loose);
  return { sets, warnings, groupIssues };
}

export function assign(
  groups: Group[],
  entries: Paper[],
  keys: string[],
  selected: string[],
  auto: boolean,
) {
  const changes: string[] = [];
  const choices = selected.map((id) => findGroup(groups, id));
  if (auto) {
    const manual = groups.filter((g) => g.kind === "manual");
    const { sets } = evaluate(manual, entries);
    for (const g of manual)
      if (
        g.auto &&
        entries.some((p) => keys.includes(p.key) && matches(p, g.auto!, sets))
      )
        choices.push(g);
  }
  for (const g of choices) {
    if (g.kind !== "manual") throw new Error("智能组由规则计算，不能手工加入");
    for (const key of keys)
      if (!g.members.includes(key)) {
        g.members.push(key);
        changes.push(g.id);
      }
  }
  return changes;
}
export function suggest(
  groups: Group[],
  items: Array<{
    title?: string | null;
    summary?: string | null;
    keywords?: string[];
    folder?: string;
  }>,
) {
  const topics = new Map<string, number>();
  const suggestions = items.map((p, index) => {
    const words = [
      ...new Set(
        (p.keywords ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    for (const w of words) topics.set(w, (topics.get(w) ?? 0) + 1);
    const text = [p.title, p.summary, p.folder, ...words]
      .join(" ")
      .toLowerCase();
    const candidates = groups.flatMap((g) => {
      if (g.kind !== "manual") return [];
      const reasons = [g.name, ...g.aliases].filter(
        (w) => w.trim() && text.includes(w.trim().toLowerCase()),
      );
      return reasons.length ? [{ id: g.id, name: g.name, reasons }] : [];
    });
    return { index, candidates };
  });
  const proposals = [...topics]
    .filter(
      ([w, count]) =>
        count >= 2 && !groups.some((g) => g.name.toLowerCase() === w),
    )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));
  return { suggestions, proposals };
}
