import { existsSync } from "node:fs";
import path from "node:path";

const SCHEDULE = path.join("data", "schedules", "egypt.json");
const PROJECT = path.join("api", "pyproject.toml");

/** Walk up from `start` until both repo markers exist. */
export function repoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start);
  for (let i = 0; i < 8; i++) {
    if (
      existsSync(path.join(dir, SCHEDULE)) &&
      existsSync(path.join(dir, PROJECT))
    ) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    "Hathor repo root not found. Walk up until data/schedules/egypt.json and api/pyproject.toml both exist. Do not join process.cwd() with '..'.",
  );
}
