import { promises as fs } from "node:fs";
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

/**
 * 只读扫描 <workspace>/literature/briefings/ 下的领域简报：
 * 支持直接放置 `<slug>.md` 或目录 `<slug>/briefing.md`（或 `<slug>/README.md`）。
 */
export async function scanLiteratureBriefings(workspaceRoot: string): Promise<LiteratureBriefingsScan> {
  const briefingsRoot = path.join(workspaceRoot, "literature", "briefings");
  const exists = await fs.stat(briefingsRoot).then(stat => stat.isDirectory(), () => false);
  if (!exists) {
    return {
      briefingsRoot: toPosix(briefingsRoot),
      exists: false,
      entries: [],
    };
  }
  const entries: LiteratureBriefingEntry[] = [];
  const children = await fs.readdir(briefingsRoot, { withFileTypes: true }).catch(() => []);
  for (const child of children) {
    if (child.isFile() && child.name.toLowerCase().endsWith(".md") && child.name.toLowerCase() !== "readme.md") {
      const fullPath = path.join(briefingsRoot, child.name);
      const stat = await fs.stat(fullPath).catch(() => undefined);
      if (!stat) continue;
      const content = await fs.readFile(fullPath, "utf8").catch(() => "");
      const slug = child.name.replace(/\.md$/i, "");
      const { title, excerpt } = extractTitleAndExcerpt(content, slug);
      entries.push({
        slug,
        title,
        relativePath: toPosix(path.relative(workspaceRoot, fullPath)),
        updatedAt: stat.mtime.toISOString(),
        bytes: stat.size,
        excerpt,
      });
    } else if (child.isDirectory()) {
      const dir = path.join(briefingsRoot, child.name);
      const candidates = ["briefing.md", "README.md", "index.md"];
      for (const candidate of candidates) {
        const fullPath = path.join(dir, candidate);
        const stat = await fs.stat(fullPath).catch(() => undefined);
        if (stat && stat.isFile()) {
          const content = await fs.readFile(fullPath, "utf8").catch(() => "");
          const { title, excerpt } = extractTitleAndExcerpt(content, child.name);
          entries.push({
            slug: child.name,
            title,
            relativePath: toPosix(path.relative(workspaceRoot, fullPath)),
            updatedAt: stat.mtime.toISOString(),
            bytes: stat.size,
            excerpt,
          });
          break;
        }
      }
    }
  }
  entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    briefingsRoot: toPosix(briefingsRoot),
    exists: true,
    entries,
  };
}
