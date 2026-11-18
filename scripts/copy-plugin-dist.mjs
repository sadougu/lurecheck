// Copies the bundled CLI (and its chunks) into plugin/dist so the Claude Code plugin is self-contained.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "plugin", "dist");
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(root, "dist"), target, {
  recursive: true,
  filter: (src) => !src.endsWith("eval.mjs"),
});
console.log(`plugin/dist updated from dist/`);
