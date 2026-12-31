import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (name) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("package, lock file and changelog name the same version", async () => {
  const { version } = JSON.parse(await read("package.json"));
  const lock = JSON.parse(await read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version], [version, version]);
  const newest = /^## (\S+)$/m.exec(await read("CHANGELOG.md"));
  assert.equal(newest?.[1], version, "the first section of CHANGELOG.md is the current version");
});
