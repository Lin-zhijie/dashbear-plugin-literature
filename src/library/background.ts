import { randomUUID } from "node:crypto";
import { z } from "zod";
import { catalogSnapshot, recordAt, type Catalog } from "./catalog.js";
import { projectGroups, type Group } from "./groups.js";
import { atomic, digest, json, locked, readOptional, within } from "./storage.js";

type Manual = Extract<Group, { kind: "manual" }>;
type Paper = Catalog["entries"][number];
type BackgroundIssue = {
  id: string;
  key: string;
  code: string;
  summary: string;
  mode: "auto" | "review" | "observe";
};

const messages = {
  record_missing: "论文缺少规范记录，不能推断书目。",
  record_unreadable: "论文记录无法解析，保留原件。",
  duplicate_key: "多个目录使用同一个论文键，不能自动合并。",
  pdf_missing: "本地正文缺失，不能自动补写或绑定。",
  directory_has_no_known_file: "目录中缺少可识别的论文材料。",
  unknown_category: "论文角色无法识别或记录受保护，保留原值。",
  missing_group_member: "分组中的论文尚未入库，原关联受保护。",
  missing_group_reference: "分组筛选条件引用的普通组不存在，无法推断目标。",
};

type RoleRepair = {
  paper: Paper;
  before: Awaited<ReturnType<typeof recordAt>>;
  topic: string;
  group: Manual | undefined;
};
type Repair = RoleRepair | { group: Manual; key: string };

function protectedAsset(value: object) {
  const data = value as Record<string, unknown>;
  return data.readOnly === true || data.editedBy === "human" || data.role === "template";
}

// Short topic labels only. Never accept a path, free-form text or a translated role.
function plausibleTopic(value: unknown): value is string {
  return typeof value === "string" && /^[\p{Script=Han}a-zA-Z0-9·-]{2,48}$/u.test(value)
    && /\p{Script=Han}/u.test(value)
    && !/^(奠基|综述|主流|前沿|基线|反证|背景|其他|未分类|未知|未分组|待定)$/.test(value);
}

async function inspect(root: string) {
  const { result, groupIssues, source } = await catalogSnapshot(root);
  // loadGroups validated this snapshot. Preserve the exact stored rows and extension fields:
  // saving the projected catalog would drop dormant folders and rewrite unrelated groups.
  const book: { schemaVersion: 1; groups: Group[] } = source === null
    ? { schemaVersion: 1, groups: [] } : JSON.parse(source);
  const stored = new Map(book.groups.map(g => [g.id, g]));
  const writable = !protectedAsset(book) && stored.size === book.groups.length;
  const issues = new Map<string, BackgroundIssue>();
  const repairs = new Map<string, Repair>();
  function report(code: keyof typeof messages, target: unknown, revision: unknown, repair?: Repair) {
    const key = digest(JSON.stringify([code, target]));
    const id = digest(JSON.stringify([key, revision]));
    let mode: BackgroundIssue["mode"] = "observe";
    let summary = messages[code];
    if (repair) {
      repairs.set(id, repair);
      if ("paper" in repair) {
        mode = repair.group ? "auto" : "review";
        summary = repair.group
          ? "角色值与唯一普通组同名，可保留分组关联、清空无效角色，不移动论文。"
          : "历史角色字段包含短中文标签，可原样保留为新主题分组并移除无效角色。先备份，不推测角色，不移动论文。";
      } else {
        mode = "auto";
        summary = "分组引用尚未入库的论文，可暂存关联，唯一对应记录入库后在原组恢复。";
      }
    }
    issues.set(key, { id, key, code, summary, mode });
    return !!repair;
  }

  const entries = new Map(result.entries.map(p => [p.key, p]));
  const duplicate = new Set(result.issues.filter(i => i.kind === "duplicate_key").map(i => i.key));
  const localIssues = [];
  for (const issue of result.issues) {
    const paper = entries.get(issue.key);
    let repair: RoleRepair | undefined;
    if (issue.kind === "unknown_category" && paper && !duplicate.has(issue.key)
        && !paper.looseFile && writable) {
      const before = await recordAt(root, paper);
      const topic = before.record.category;
      if (plausibleTopic(topic) && !protectedAsset(before.record)
          && (before.record.key === undefined || before.record.key === paper.key)) {
        const matches = result.collections.filter(g => g.name === topic);
        const group = matches[0];
        const dormant = book.groups.some(g => g.name.trim().toLowerCase() === topic.toLowerCase() && g.id !== group?.id);
        if (!dormant && (!group || (matches.length === 1 && group.kind === "manual"
            && !protectedAsset(stored.get(group.id) ?? group)))) {
          repair = { paper, before, topic, group };
        }
      }
    }
    const revision = repair
      ? [digest(repair.before.raw!), repair.group?.id, repair.group?.folder, repair.group?.parentId,
          repair.group?.members.includes(issue.key)]
      : paper?.recordStamp;
    if (!report(issue.kind, paper?.directory ?? issue.key, revision, repair)) localIssues.push(issue);
  }

  const localWarnings: string[] = [];
  for (const [i, issue] of groupIssues.entries()) {
    const group = stored.get(issue.groupId);
    const repair = issue.kind === "missing_group_member" && group?.kind === "manual"
      && writable && !protectedAsset(group) && group.members.includes(issue.key)
      ? { group, key: issue.key } : undefined;
    const revision = [group?.name, group?.parentId, group?.kind === "manual" && group.folder, !!repair];
    if (!report(issue.kind, issue, revision, repair)) localWarnings.push(result.warnings[i]!);
  }
  const backgroundIssues = [...issues.values()].sort((a, b) => a.key.localeCompare(b.key));
  const catalog = { ...result, backgroundIssues, localIssues, localWarnings };
  return { catalog, source, book, repairs };
}

export async function backgroundCatalog(root: string) {
  return (await inspect(root)).catalog;
}

export type BrowserCatalog = Catalog & Partial<Pick<Awaited<ReturnType<typeof backgroundCatalog>>,
  "localIssues" | "localWarnings">> & { backgroundManaged?: boolean };

async function backup(root: string, dir: string, kind: "record" | "groups", raw: string) {
  const file = await within(root, dir, "history", kind + "-" + digest(raw) + ".json");
  const existing = await readOptional(file);
  if (existing === null) await atomic(file, raw, null);
  else if (existing !== raw) throw new Error("历史备份内容不一致，未替换原件");
}

async function repairSelected(root: string, ids: Set<string>) {
  const { book, source, repairs, catalog } = await inspect(root);
  const roles: RoleRepair[] = [];
  const added = new Map<string, Manual>();
  let changed = false;
  for (const id of ids) {
    const repair = repairs.get(id);
    if (!repair) continue;
    if ("paper" in repair) {
      const { paper, group, topic, before } = repair;
      await backup(root, paper.directory, "record", before.raw!);
      roles.push(repair);
      if (group?.members.includes(paper.key)) continue;
      let target = group ? book.groups.find(g => g.id === group.id) : added.get(topic);
      if (!target) {
        // Link to a folder only by its existing identity. A new label stays metadata-only.
        target = { kind: "manual", id: group?.id ?? randomUUID(), name: topic, members: [], aliases: [],
          ...(group?.folder ? { folder: group.folder, parentId: group.parentId } : {}) };
        book.groups.push(target);
        added.set(topic, target);
      }
      if (target.kind !== "manual") throw new Error("目标分组已变化");
      target.members.push(paper.key);
    } else {
      const { group, key } = repair;
      group.members = group.members.filter(k => k !== key);
      group.pendingMembers = [...new Set([...(group.pendingMembers ?? []), key])];
    }
    changed = true;
  }
  // Persist links before clearing invalid roles. An interrupted batch can safely be rescanned:
  // a redundant association is harmless, losing the only copy of a topic is not.
  const groups = await within(root, "literature", "groups.json");
  const next = changed ? json(book) : source;
  if (changed && next !== null) {
    const projected = projectGroups(next, catalog);
    for (const { paper, topic } of roles) {
      if (!projected.some(g => g.kind === "manual" && g.name === topic && g.members.includes(paper.key)))
        throw new Error("无法确认主题分组，保留原角色");
    }
    await backup(root, "literature", "groups", source ?? "null\n");
    for (const { paper, before } of roles) {
      if (await readOptional(await within(root, paper.directory, "record.json")) !== before.raw)
        throw new Error("论文已变化，保留原分组");
    }
    await atomic(await within(root, groups), next, source);
  }
  for (const { paper, before } of roles) {
    if (await readOptional(await within(root, groups)) !== next) throw new Error("分组已变化，保留原角色");
    const record = { ...before.record };
    delete record.category;
    const target = await within(root, paper.directory, "record.json");
    await atomic(target, json(record), before.raw);
  }
}

export async function inspectBackground(root: string) {
  return { backgroundIssues: (await backgroundCatalog(root)).backgroundIssues };
}

export async function repairBackground(root: string, input: unknown) {
  const { ids } = z.strictObject({ ids: z.array(z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/)).min(1).max(512) }).parse(input);
  return locked(root, async () => {
    await repairSelected(root, new Set(ids));
    return inspectBackground(root);
  });
}
