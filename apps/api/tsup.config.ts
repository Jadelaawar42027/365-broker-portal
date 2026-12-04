/**
 * File: apps/api/tsup.config.ts
 * Purpose: Builds the API (dist/server.js), the pre-deploy release command (dist/release.js) and the AI roster backfill
 * (dist/ai-roster-backfill.js, run inside the Railway api service) as ESM bundles. Workspace packages
 * (@bp/*) are bundled in because they ship TypeScript source; npm dependencies stay external.
 *
 * Functions:
 * - none
 */
import { defineConfig } from "tsup";

export default defineConfig({
  entry: { server: "src/server.ts", release: "src/release.ts", "ai-roster-backfill": "scripts/ai-roster-backfill.ts" },
  format: ["esm"],
  platform: "node",
  target: "node24",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  noExternal: [/^@bp\//],
});
