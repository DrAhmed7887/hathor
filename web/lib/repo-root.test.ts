import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { repoRoot } from "./repo-root.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

test("repoRoot finds the schedule from web/ and from the repo root", () => {
  const fromWeb = repoRoot(here);
  const fromRepo = repoRoot(path.resolve(here, "..", ".."));
  assert.equal(fromWeb, fromRepo);
  assert.equal(
    existsSync(path.join(fromWeb, "data", "schedules", "egypt.json")),
    true,
  );
});

test("joining cwd with .. misses the schedule when cwd is the repo root", () => {
  const root = repoRoot(here);
  const guessed = path.join(root, "..", "data", "schedules", "egypt.json");
  assert.equal(existsSync(guessed), false);
  assert.equal(
    existsSync(path.join(root, "data", "schedules", "egypt.json")),
    true,
  );
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((rel) => rel.endsWith(".ts") || rel.endsWith(".tsx"))
    .map((rel) => path.join(dir, rel));
}

const CWD_PARENT = /process\.cwd\(\)\s*,\s*["'`]\.\.(?:["'`]|\/)/;

test("app, lib and components do not join process.cwd() with ..", () => {
  const web = path.join(repoRoot(here), "web");
  const hits = ["app", "lib", "components"]
    .flatMap((dir) => sourceFiles(path.join(web, dir)))
    .filter((file) => !file.endsWith("repo-root.test.ts"))
    .filter((file) => CWD_PARENT.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(web, file));
  assert.deepEqual(
    hits,
    [],
    'Use repoRoot() from web/lib/repo-root.ts. Do not join process.cwd() with "..".',
  );
});
