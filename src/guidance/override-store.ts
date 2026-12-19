import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginGuidanceStatus } from "../types/plugin-contract.js";

export interface PluginGuidanceEntryOverride {
  title?: string;
  summary?: string;
  content: string;
  triggers?: string[];
  taskTypes?: string[];
  stages?: string[];
  artifactTypes?: string[];
  prerequisites?: string[];
  acceptanceChecks?: string[];
  status?: PluginGuidanceStatus;
  updatedAt: string;
}

export interface PluginGuidanceCustomEntry {
  id: string;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  triggers: string[];
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: PluginGuidanceStatus;
  updatedAt: string;
}

export interface LiteratureGuidanceOverrideStoreData {
  schemaVersion: 1;
  overrides: Record<string, PluginGuidanceEntryOverride>;
  customEntries: PluginGuidanceCustomEntry[];
  customPhilosophy?: string;
}

export interface LiteratureGuidanceOverridePathOptions {
  overridePath?: string;
  overrideDir?: string;
}

export function defaultLiteratureGuidanceOverridePath(): string {
  const fromEnv = process.env.DASHBEAR_LITERATURE_GUIDANCE_OVERRIDES_PATH?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), ".dashbear", "guidance-overrides", "literature.json");
}

export function resolveLiteratureGuidanceOverridePath(
  options?: LiteratureGuidanceOverridePathOptions,
): string {
  if (options?.overridePath?.trim()) {
    return path.resolve(options.overridePath.trim());
  }
  if (options?.overrideDir?.trim()) {
    return path.join(path.resolve(options.overrideDir.trim()), "literature-guidance-overrides.json");
  }
  return defaultLiteratureGuidanceOverridePath();
}

export function emptyOverrideStoreData(): LiteratureGuidanceOverrideStoreData {
  return {
    schemaVersion: 1,
    overrides: {},
    customEntries: [],
  };
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string").map(s => s.trim()).filter(Boolean);
}

function asStatus(value: unknown): PluginGuidanceStatus | undefined {
  if (value === "active" || value === "disabled" || value === "archived") return value;
  return undefined;
}

function normalizeOverride(raw: unknown): PluginGuidanceEntryOverride | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.content !== "string") return null;
  const title = typeof obj.title === "string" && obj.title.trim() ? obj.title : undefined;
  const summary = typeof obj.summary === "string" ? obj.summary : undefined;
  const triggers = asStringArray(obj.triggers);
  const taskTypes = asStringArray(obj.taskTypes);
  const stages = asStringArray(obj.stages);
  const artifactTypes = asStringArray(obj.artifactTypes);
  const prerequisites = asStringArray(obj.prerequisites);
  const acceptanceChecks = asStringArray(obj.acceptanceChecks);
  const status = asStatus(obj.status);
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : new Date().toISOString();
  return {
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
    content: obj.content,
    ...(triggers === undefined ? {} : { triggers }),
    ...(taskTypes === undefined ? {} : { taskTypes }),
    ...(stages === undefined ? {} : { stages }),
    ...(artifactTypes === undefined ? {} : { artifactTypes }),
    ...(prerequisites === undefined ? {} : { prerequisites }),
    ...(acceptanceChecks === undefined ? {} : { acceptanceChecks }),
    ...(status === undefined ? {} : { status }),
    updatedAt,
  };
}

function normalizeCustomEntry(raw: unknown): PluginGuidanceCustomEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const categoryId = typeof obj.categoryId === "string" ? obj.categoryId.trim() : "";
  const slug = typeof obj.slug === "string" ? obj.slug.trim() : "";
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  const content = typeof obj.content === "string" ? obj.content : "";
  if (!id || !categoryId || !title) return null;
  return {
    id,
    categoryId,
    slug: slug || id,
    title,
    summary: typeof obj.summary === "string" ? obj.summary : "",
    content,
    triggers: asStringArray(obj.triggers) ?? [],
    taskTypes: asStringArray(obj.taskTypes) ?? [],
    stages: asStringArray(obj.stages) ?? [],
    artifactTypes: asStringArray(obj.artifactTypes) ?? [],
    prerequisites: asStringArray(obj.prerequisites) ?? [],
    acceptanceChecks: asStringArray(obj.acceptanceChecks) ?? [],
    status: asStatus(obj.status) ?? "active",
    updatedAt: typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : new Date().toISOString(),
  };
}

export async function readLiteratureGuidanceOverrides(
  overridePath?: string,
): Promise<LiteratureGuidanceOverrideStoreData> {
  const target = overridePath ? path.resolve(overridePath) : defaultLiteratureGuidanceOverridePath();
  let rawText: string;
  try {
    rawText = await fs.readFile(target, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return emptyOverrideStoreData();
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ""));
  } catch {
    return emptyOverrideStoreData();
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyOverrideStoreData();
  }
  const obj = parsed as Record<string, unknown>;
  const overrides: Record<string, PluginGuidanceEntryOverride> = {};
  if (obj.overrides && typeof obj.overrides === "object" && !Array.isArray(obj.overrides)) {
    for (const [key, val] of Object.entries(obj.overrides as Record<string, unknown>)) {
      const normalized = normalizeOverride(val);
      if (normalized) overrides[key] = normalized;
    }
  }
  const customEntries: PluginGuidanceCustomEntry[] = [];
  if (Array.isArray(obj.customEntries)) {
    for (const item of obj.customEntries) {
      const normalized = normalizeCustomEntry(item);
      if (normalized) customEntries.push(normalized);
    }
  }
  const customPhilosophy = typeof obj.customPhilosophy === "string" && obj.customPhilosophy.trim().length > 0
    ? obj.customPhilosophy
    : undefined;

  return {
    schemaVersion: 1,
    overrides,
    customEntries,
    ...(customPhilosophy === undefined ? {} : { customPhilosophy }),
  };
}

export async function writeLiteratureGuidanceOverrides(
  data: LiteratureGuidanceOverrideStoreData,
  overridePath?: string,
): Promise<void> {
  const target = overridePath ? path.resolve(overridePath) : defaultLiteratureGuidanceOverridePath();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const payload: LiteratureGuidanceOverrideStoreData = {
    schemaVersion: 1,
    overrides: data.overrides,
    customEntries: data.customEntries,
    ...(data.customPhilosophy !== undefined && data.customPhilosophy.trim().length > 0
      ? { customPhilosophy: data.customPhilosophy }
      : {}),
  };
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  const tmpPath = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await fs.writeFile(tmpPath, serialized, "utf8");
  try {
    await fs.rename(tmpPath, target);
  } catch {
    await fs.writeFile(target, serialized, "utf8");
    await fs.unlink(tmpPath).catch(() => undefined);
  }
}
