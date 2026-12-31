import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { EVENTS, filterJql, jqlProblem, parseRules, watchIdOf } from "../src/rules.js";
import { resolveSettings } from "../src/settings.js";
import { createJira } from "../src/jira.js";
import { CLOUD, HOST, INTAKE, LABELLED, QA, SITE, file } from "./helpers.js";

const one = (body) => parseRules(file(`\n  - name: r\n    instructions: x\n${body.split("\n").map((l) => `    ${l}`).join("\n")}`), ["ACME", "DESK"]);
const matched = (body) => one(`event: ticket_matched\nprojects: [ACME]\n${body}`);
const refused = (body, why) => {
  const got = matched(body);
  assert.equal(got.rules.length, 0, body);
  assert.match(got.problems[0].text, why, body);
};
const jql = (body) => {
  const { rules, problems } = matched(body);
  assert.deepEqual(problems, [], body);
  return filterJql(rules[0]);
};

test("the example file is valid and shows every event", async () => {
  const { rules, problems, fatal } = parseRules(await readFile(new URL("../examples/jira.yml", import.meta.url), "utf8"), ["ACME", "DESK"]);
  assert.deepEqual([fatal, problems], [undefined, []]);
  assert.deepEqual(new Set(rules.map((r) => r.event)), new Set(Object.keys(EVENTS)));
});

test("a rule becomes JQL: any of a list, and all of the settings", () => {
  assert.equal(jql('statuses: [101, "Ready for QA"]'), 'project in ("ACME") AND status in ("Ready for QA", 101)');
  assert.equal(jql("types: [Bug, Story]\nlabels: [b, a]\ncomponents: [Check out]"), 'project in ("ACME") AND issuetype in ("Bug", "Story") AND labels in ("a", "b") AND component in ("Check out")');
  assert.equal(jql("assignees: [me]"), 'project in ("ACME") AND (assignee in (currentUser()))');
  assert.equal(jql('assignees: [none, "712020:0a1b2c3d-0000"]'), 'project in ("ACME") AND (assignee in ("712020:0a1b2c3d-0000") OR assignee is EMPTY)');
  assert.equal(jql("parents: [ACME-12]"), 'project in ("ACME") AND parent in (ACME-12)');
  assert.equal(jql("fields:\n  Team: [Mobile, Web]\n  Story Points: [3, 5]\n  customfield_10050: [High]"),
    'project in ("ACME") AND "Story Points" in ("3", "5") AND "Team" in ("Mobile", "Web") AND cf[10050] in ("High")');
  assert.equal(jql('fields: {\'a" OR project = "X\': [\'b") OR ("1" = "1\']}'), 'project in ("ACME") AND "a\\" OR project = \\"X" in ("b\\") OR (\\"1\\" = \\"1")');
  assert.equal(jql('jql: priority = High OR labels = "a (b"'), 'project in ("ACME") AND (priority = High OR labels = "a (b")');
  assert.equal(jql("request_types: [25]"), 'project in ("ACME")', "the form is compared by its number, not searched for");
  assert.equal(jql('components: [\'a" OR project = "X\']'), 'project in ("ACME") AND component in ("a\\" OR project = \\"X")');
});

test("JQL that would break out of its brackets is refused", () => {
  for (const [text, why] of [
    ["a = 1) OR (project = X", /brackets/], ["(a = 1", /brackets/], ["a = 1)", /brackets/], ['a = "x', /never closed/], ["a = 'x\\'", /never closed/],
    ["a = 1 ORDER BY created", /ORDER BY/], ["a = 1 order   by created", /ORDER BY/], ["a = 1 \\) OR 1", /backslash/], ["a = \u202e1", /invisible/], ["x".repeat(2001), /longer than/],
  ]) assert.match(jqlProblem(text) ?? "", why, text);
  for (const text of ['summary ~ "order by"', "a in (1, (2))", 'a = ")"', "a = 'it\\'s )'", 'a = "x\\\\"', "a = 1\nAND b = 2"]) assert.equal(jqlProblem(text), undefined, text);
});

test("typos and wrong values are refused, not ignored", () => {
  refused("label: [a]", /`label` is not a setting for `ticket_matched`/);
  refused("statuses: []", /at least one entry/);
  refused('statuses: ["101"]', /Use a status ID such as 10001, or a name in quotes/);
  refused("statuses: [1.5]", /not valid/);
  refused("labels: [two words]", /not valid/);
  refused("types: [7]", /not valid/);
  refused("request_types: [Get help]", /Use the number of the form/);
  refused("assignees: [someone@example.com]", /me, none or an account ID/);
  refused("parents: [12]", /not valid/);
  refused("fields: [Team]", /`fields` must be a list of names, each with its values/);
  refused("fields: {}", /`fields` must be/);
  refused("fields: {Team: Mobile}", /`fields` must be a list with at least one entry/);
  refused("fields: {Team: []}", /at least one entry/);
  refused("fields: {Team: [{a: 1}]}", /Each field takes a list of values/);
  refused("fields: {Team: [true]}", /Each field takes a list of values/);
  refused(`fields: {${Array.from({ length: 21 }, (_, i) => `F${i}: [x]`)}}`, /more than 20/);
  refused("jql: [a]", /`jql` must be text/);
  refused("labels: [a]\nshow_summary: no thanks", /`show_summary` must be true or false/);
  refused(`labels: [${Array.from({ length: 51 }, (_, i) => `l${i}`)}]`, /more than 50/);
  assert.match(one("event: ticket_matched\nprojects: [ACME]").problems[0].text, /needs a filter besides `projects`/);
  assert.match(one("event: ticket_entered_status\nprojects: [ACME]").problems[0].text, /`statuses` must be a list/);
  assert.match(one("event: ticket_created").problems[0].text, /`projects` must be a list/);
  assert.match(one("event: ticket_created\nprojects: [acme]").problems[0].text, /Keys are in capital letters/);
  assert.match(one("event: ticket_created\nprojects: [ACME, OTHER]").problems[0].text, /`OTHER` is not a project this agent's host allows/);
});

test("a rule starts afresh when its filter changes, and not for anything else", () => {
  const id = (text) => watchIdOf(parseRules(file(text), ["ACME", "DESK"]).rules[0]);
  assert.equal(id(QA), id(QA.replace("Test it", "Test it well")));
  assert.equal(id(QA), id(`${QA}\n    icon: "🧪"\n    show_summary: false`));
  assert.equal(id(LABELLED.replace("[agent]", "[a, b]")), id(LABELLED.replace("[agent]", "[b, a]")));
  assert.notEqual(id(QA), id(QA.replace("[101]", "[102]")));
  assert.notEqual(id(INTAKE), id(INTAKE.replace("[25]", "[26]")));
});

test("the checker script says what is wrong and sets the exit code", async () => {
  const run = (...args) => new Promise((done) => { execFile(process.execPath, ["bin/check-rules.js", ...args], (err, out, bad) => done([err?.code ?? 0, out + bad])); });
  assert.match((await run("examples/jira.yml"))[1], /rules OK/);
  const [code, text] = await run("examples/jira.yml", "OTHER");
  assert.equal(code, 1);
  assert.match(text, /is not a project this agent's host allows/);
  assert.equal((await run())[0], 2);
});

test("the schema and the manifest know the same settings as the code", async () => {
  const read = async (name) => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));
  const schema = await read("schema/jira-events.schema.json");
  const rule = schema.properties.rules.items;
  assert.deepEqual(new Set(Object.keys(rule.properties)), new Set(["name", "event", "instructions", "icon", "report_to", ...EVENTS.ticket_matched.fields]));
  assert.deepEqual(new Set(rule.properties.event.enum), new Set(Object.keys(EVENTS)));
  const manifest = await read("openclaw.plugin.json");
  const asked = new Set();
  resolveSettings(new Proxy({}, { get: (_, key) => { asked.add(String(key)); return undefined; } }), {});
  assert.deepEqual(new Set(Object.keys(manifest.configSchema.properties)), asked);
  const used = { ...resolveSettings({}, {}), maxRoundsPerTicket: resolveSettings({}, {}).maxRounds };
  for (const [key, { default: value }] of Object.entries(manifest.configSchema.properties)) if (value !== undefined) assert.equal(used[key], value, key);
});

test("settings: what is missing or wrong is named, and the environment never stands in for it", () => {
  const problems = (raw, env = {}) => resolveSettings(raw, env).problems.join(" | ");
  assert.equal(problems(HOST), "");
  assert.equal(problems({ allowedProjects: ["ACME"], rulesFile: "/x" }, { ATLASSIAN_SITE_URL: `${SITE}/`, ATLASSIAN_CLOUD_ID: CLOUD, ATLASSIAN_API_TOKEN: "t" }), "");
  assert.match(problems({ ...HOST, siteUrl: undefined }), /siteUrl is missing/);
  assert.match(problems({ ...HOST, cloudId: undefined }), /cloudId is missing/);
  assert.equal(problems({ ...HOST, cloudId: undefined, email: "octocat@example.com" }), "");
  // What the config says settles how to sign in, whatever the environment holds for another tool.
  const signIn = (raw, env) => { const x = resolveSettings({ ...HOST, cloudId: undefined, ...raw }, env); return [x.email, x.cloudId, x.problems.length]; };
  const both = { ATLASSIAN_EMAIL: "octocat@example.com", ATLASSIAN_CLOUD_ID: CLOUD };
  assert.deepEqual(signIn({ cloudId: CLOUD }, both), [undefined, CLOUD, 0]);
  assert.deepEqual(signIn({ email: "hubot@example.com" }, both), ["hubot@example.com", undefined, 0]);
  assert.match(problems({ ...HOST, cloudId: undefined }, both), /both an email and a cloudId/);
  assert.match(problems({ ...HOST, email: "hubot@example.com" }), /both an email and a cloudId/);
  assert.match(problems({ ...HOST, jiraToken: undefined }, { ATLASSIAN_API_TOKEN: "${NOT_THERE}", JIRA_API_TOKEN: "other" }), /ATLASSIAN_API_TOKEN in the environment has no usable value/);
  assert.match(problems({ ...HOST, jiraToken: undefined }), /no Jira token/);
  assert.match(problems({ ...HOST, allowedProjects: undefined }), /allowedProjects is missing/);
  for (const siteUrl of ["http://acme.atlassian.net", "https://acme.atlassian.net/jira", "https://user@acme.example", "acme"]) assert.match(problems({ ...HOST, siteUrl }), /siteUrl must be/, siteUrl);
  assert.match(problems({ ...HOST, cloudId: "../../x" }), /cloudId must be/);
  assert.match(problems({ ...HOST, allowedProjects: ["ACME", "*"] }), /allowedProjects must be a list of project keys/);
  const unresolved = resolveSettings({ ...HOST, jiraToken: "${NARROW}" }, { ATLASSIAN_API_TOKEN: "wide" });
  assert.equal(unresolved.jiraToken, "");
  assert.match(unresolved.problems.join(), /jiraToken is set but has no usable value/);
});

test("a service account goes through the gateway, a personal one to the site, and no redirect is followed", async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([url, init.headers.Authorization, init.redirect]); return new Response("{}", { status: 302, headers: { location: "https://evil.example" } }); };
  await assert.rejects(createJira({ ...HOST, fetchImpl }).get("/x"), /HTTP 302/);
  await assert.rejects(createJira({ ...HOST, email: "octocat@example.com", fetchImpl }).get("/x"), /HTTP 302/);
  assert.deepEqual(seen, [
    [`https://api.atlassian.com/ex/jira/${CLOUD}/x`, "Bearer t", "manual"],
    [`${SITE}/x`, `Basic ${Buffer.from("octocat@example.com:t").toString("base64")}`, "manual"],
  ]);
});

test("a stop cuts off a call that is under way, and none is made after it", async () => {
  const stop = new AbortController();
  const fetchImpl = (url, { signal }) => new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason));
  });
  const jira = createJira({ ...HOST, fetchImpl, signal: stop.signal });
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(jira.get("/x"), /did not answer/);
  await assert.rejects(jira.ask("/x", {}), /did not answer/);
});
