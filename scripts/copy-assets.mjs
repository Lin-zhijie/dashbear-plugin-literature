import { cp, copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const workerSrc = path.join(pkgRoot, "src", "core", "literature-download-worker.py");
const workerDstDir = path.join(pkgRoot, "dist", "core");
await mkdir(workerDstDir, { recursive: true });
await copyFile(workerSrc, path.join(workerDstDir, "literature-download-worker.py"));

const guidanceSrc = path.join(pkgRoot, "guidance");
const guidanceDst = path.join(pkgRoot, "dist", "guidance");
await mkdir(guidanceDst, { recursive: true });
await cp(guidanceSrc, guidanceDst, { recursive: true, force: true });
