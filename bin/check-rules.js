#!/usr/bin/env node
// Checks a rules file without running anything and without asking Jira. For a pre-merge check
// in the repository that holds the rules:
//   node bin/check-rules.js events/jira.yml [allowed project ...]

import { checkRulesFile } from "openclaw-events-core";
import { parseRules } from "../src/rules.js";

const [file, ...allowed] = process.argv.slice(2);
if (!file) {
  console.error("usage: check-rules.js <rules.yml> [allowed project ...]");
  process.exit(2);
}
// Without a list every project in the file counts as allowed. The host still has its own.
process.exit(await checkRulesFile(file, (source) => parseRules(source, allowed.length ? allowed : source.match(/\b[A-Z][A-Z0-9_]{1,49}\b/g) ?? [])));
