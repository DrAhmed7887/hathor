import { test } from "node:test";
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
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

test("app routes do not join process.cwd() with ..", () => {
  const app = path.join(repoRoot(here), "web", "app");
  const route = path.join(app, "api", "schedule", "[country]", "route.ts");
  const text = readFileSync(route, "utf8");
  assert.equal(
    text.includes('process.cwd(), ".."'),
    false,
    'Use repoRoot() from web/lib/repo-root.ts. Do not join process.cwd() with "..".',
  );
});
