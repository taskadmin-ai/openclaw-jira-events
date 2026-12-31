// Prints the CHANGELOG.md section of one version, for the release workflow.

import { readFile } from "node:fs/promises";

const version = process.argv[2];
const text = await readFile(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const section = text.split(/^## /m).find((s) => (s.split("\n", 1)[0] ?? "").trim() === version);
const body = section?.slice(section.indexOf("\n")).trim();
if (!body) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
console.log(body);
