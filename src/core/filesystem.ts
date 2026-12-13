import { promises as fs } from "node:fs";
import path from "node:path";
import { PluginError } from "../types/plugin-contract.js";

export function assertInside(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    return resolvedCandidate;
  }
  throw new PluginError("PERMISSION_DENIED", "Path escapes the authorized root", {
    root: resolvedRoot,
    candidate: resolvedCandidate,
  });
}

export interface RemovedLink {
  path: string;
  target?: string;
}

async function lstatOrUndefined(target: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | undefined> {
  try {
    return await fs.lstat(target);
  } catch {
    return undefined;
  }
}

async function readLinkTarget(linkPath: string): Promise<string | undefined> {
  try {
    return await fs.readlink(linkPath);
  } catch {
    return undefined;
  }
}

async function unlinkLinkOnly(linkPath: string): Promise<void> {
  try {
    await fs.unlink(linkPath);
  } catch {
    await fs.rmdir(linkPath);
  }
}

async function removeFileEntry(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    await fs.chmod(filePath, 0o666).catch(() => undefined);
    await fs.rm(filePath, { force: true });
  }
}

/**
 * Recursively remove a path without ever following symlinks or junctions.
 */
export async function removePathWithoutFollowingLinks(target: string): Promise<RemovedLink[]> {
  const removed: RemovedLink[] = [];
  const stat = await lstatOrUndefined(target);
  if (stat === undefined) return removed;
  if (stat.isSymbolicLink()) {
    const linkTarget = await readLinkTarget(target);
    await unlinkLinkOnly(target);
    removed.push({ path: target, ...(linkTarget === undefined ? {} : { target: linkTarget }) });
    return removed;
  }
  if (stat.isDirectory()) {
    for (const name of await fs.readdir(target)) {
      removed.push(...await removePathWithoutFollowingLinks(path.join(target, name)));
    }
    try {
      await fs.rmdir(target);
    } catch {
      await fs.rm(target, { recursive: true, force: true });
    }
    return removed;
  }
  await removeFileEntry(target);
  return removed;
}
