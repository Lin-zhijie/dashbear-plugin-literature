import { promises as fs, type Stats } from "node:fs";
import path from "node:path";

export interface LiteratureBriefingEntry {
  slug: string;
  title: string;
  /** Relative to workspaceRoot, posix separators, e.g. literature/briefings/fpga-overview.md */
  relativePath: string;
  updatedAt: string;
  bytes: number;
  excerpt: string;
}

export interface LiteratureBriefingsScan {
  briefingsRoot: string;
  exists: boolean;
  entries: LiteratureBriefingEntry[];
}

function toPosix(value: string): string {
  return value.replaceAll(path.sep, "/");
}

function extractTitleAndExcerpt(content: string, fallback: string): { title: string; excerpt: string } {
  const lines = content.replaceAll("\r\n", "\n").split("\n");
  let title = fallback;
  const bodyLines: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1?.[1] && title === fallback) {
      title = h1[1].trim();
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith("|") || trimmed.startsWith("```")) continue;
    const clean = trimmed.replace(/^>\s*/, "").replace(/[*_`]/g, "").trim();
    if (clean.length > 0) bodyLines.push(clean);
    if (bodyLines.join(" ").length >= 160) break;
  }
  const excerpt = bodyLines.join(" ").slice(0, 180);
  return { title, excerpt };
}

// 计数和列表共用入口规则。目录型报告只认第一个匹配的入口，附件不参与计数。
async function findBriefingFiles(workspaceRoot: string) {
  const briefingsRoot = path.join(workspaceRoot, "literature", "briefings");
  const files: { slug: string; fullPath: string; stat?: Stats }[] = [];
  const children = await fs.readdir(briefingsRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  if (!children) return { briefingsRoot, exists: false, files };
  for (const child of children) {
    if (child.isFile() && child.name.toLowerCase().endsWith(".md") && child.name.toLowerCase() !== "readme.md") {
      files.push({ slug: child.name.replace(/\.md$/i, ""), fullPath: path.join(briefingsRoot, child.name) });
    } else if (child.isDirectory()) {
      const dir = path.join(briefingsRoot, child.name);
      const candidates = ["briefing.md", "README.md", "index.md"];
      for (const candidate of candidates) {
        const fullPath = path.join(dir, candidate);
        const stat = await fs.stat(fullPath).catch(() => undefined);
        if (stat && stat.isFile()) {
          files.push({ slug: child.name, fullPath, stat });
          break;
        }
      }
    }
  }
  return { briefingsRoot, exists: true, files };
}

// Resolving a link only needs file identities, never the contents of every briefing.
export async function listBriefingLocations(workspaceRoot: string) {
  const { files } = await findBriefingFiles(workspaceRoot);
  return files.map(({ slug, fullPath }) => ({ slug, relativePath: toPosix(path.relative(workspaceRoot, fullPath)) }));
}

export async function countLiteratureBriefings(workspaceRoot: string): Promise<number> {
  return (await findBriefingFiles(workspaceRoot)).files.length;
}

export async function scanLiteratureBriefings(workspaceRoot: string): Promise<LiteratureBriefingsScan> {
  const { briefingsRoot, exists, files } = await findBriefingFiles(workspaceRoot);
  const entries: LiteratureBriefingEntry[] = [];
  for (const { slug, fullPath, stat: known } of files) {
    const stat = known ?? await fs.stat(fullPath).catch(() => undefined);
    if (!stat?.isFile()) continue;
    const content = await fs.readFile(fullPath, "utf8").catch(() => "");
    entries.push({
      slug,
      ...extractTitleAndExcerpt(content, slug),
      relativePath: toPosix(path.relative(workspaceRoot, fullPath)),
      updatedAt: stat.mtime.toISOString(),
      bytes: stat.size,
    });
  }
  entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { briefingsRoot: toPosix(briefingsRoot), exists, entries };
}
