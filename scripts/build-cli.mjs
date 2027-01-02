import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const { catalog, help } = JSON.parse(
  execFileSync(process.execPath, ["dist/cli/main.js", "--help", "--json"], {
    encoding: "utf8",
    env: { ...process.env, DASHBEAR_CLI_PREFIX: undefined },
  }),
);
const manifest = JSON.parse(await readFile("dashbear-plugin.json", "utf8"));
assert.equal(manifest.cli.executable, "dashbear-literature");
assert.equal(catalog.schemaVersion, 1);
const names = new Set();
for (const row of catalog.commands) {
  assert.ok(
    !names.has(row.command) && help.includes("  " + row.command + "    "),
  );
  names.add(row.command);
  for (const example of row.examples)
    assert.ok(
      example.startsWith(manifest.cli.executable + " " + row.command + " "),
    );
}
await writeFile(
  manifest.cli.catalog,
  JSON.stringify(catalog, null, 2) + "\n",
  "utf8",
);
const guides = {};
for (const file of await readdir("guidance"))
  if (file.endsWith(".md"))
    guides[file] = await readFile("guidance/" + file, "utf8");
const worker = await readFile("src/core/literature-download-worker.py", "utf8");
await build({
  entryPoints: ["src/cli/main.ts"],
  outfile: "dist/cli/dashbear-literature.cjs",
  platform: "node",
  format: "cjs",
  target: "node22",
  bundle: true,
  define: {
    PACKED_WORKER: JSON.stringify(worker),
    PACKED_GUIDES: JSON.stringify(guides),
    "import.meta.url": JSON.stringify("file:///embedded/cli.js"),
  },
});
console.log("CLI v1 · " + names.size + " commands");
