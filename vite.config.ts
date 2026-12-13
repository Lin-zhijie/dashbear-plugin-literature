import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const pkgRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: pkgRoot,
  base: "./",
  plugins: [react()],
  build: {
    outDir: path.resolve(pkgRoot, "dist-ui"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
