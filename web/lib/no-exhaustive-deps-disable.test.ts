import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = ["app", "components", "lib"].map((dir) => path.join(webRoot, dir));

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules") continue;
      found.push(...sourceFiles(full));
      continue;
    }
    if (full.endsWith(".ts") || full.endsWith(".tsx")) found.push(full);
  }
  return found;
}

const DISABLE =
  /eslint-disable(?:-next-line|-line)?[^\n]*react-hooks\/exhaustive-deps/;

test("exhaustive-deps disable comments are absent", () => {
  const hits: string[] = [];
  for (const root of roots) {
    for (const file of sourceFiles(root)) {
      if (file.endsWith("no-exhaustive-deps-disable.test.ts")) continue;
      const text = readFileSync(file, "utf8");
      if (DISABLE.test(text)) hits.push(path.relative(webRoot, file));
    }
  }
  assert.deepEqual(
    hits,
    [],
    "List the hook dependency, or move the callback above the effect. Do not disable exhaustive-deps.",
  );
});
