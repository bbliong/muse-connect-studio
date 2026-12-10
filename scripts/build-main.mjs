import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
fs.mkdirSync(path.join(root, "dist/main"), { recursive: true });
fs.mkdirSync(path.join(root, "dist/preload"), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src/main/main.ts")],
  outfile: path.join(root, "dist/main/main.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
});

await esbuild.build({
  entryPoints: [path.join(root, "src/preload/appPreload.ts")],
  outfile: path.join(root, "dist/preload/app-preload.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
});

await esbuild.build({
  entryPoints: [path.join(root, "src/preload/chatPreload.ts")],
  outfile: path.join(root, "dist/preload/chat-preload.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["electron"],
  sourcemap: true,
  logLevel: "info",
});
