import assert from "node:assert/strict";
import { test } from "node:test";
import { INTAKE, LABELLED, QA, SITE, file, host } from "./helpers.js";

const finish = async (h) => { h.end(); await h.tick(); };

test("a ticket that enters the status gets a message and a run", async () => {
  const h = host(file(QA));
  const t = h.jira.create("ACME", { summary: "Login <!channel> is broken" });
  await h.tick();
  assert.equal(h.started.length, 0);
  h.jira.move(t, "101");
  await h.tick();
  assert.deepEqual(h.texts(), [`📥 **[qa-ready]** [${t.key}](<${SITE}/browse/${t.key}>): Login ‹!channel› is broken`]);
  assert.match(h.started[0].message, new RegExp(`The ticket ${SITE}/browse/${t.key} entered a status this rule watches \\(round 1, attempt 1\\)`));
  assert.doesNotMatch(h.started[0].message, /Login/, "nothing that was typed into the ticket reaches the task");
  await finish(h);
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("what is in the status when the rule goes live is left alone, until it comes back", async () => {
  const h = host(file(QA));
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 0);
  h.jira.move(t, "102");
  await h.tick();
  h.jira.move(t, "101");
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("coming back is a new round in the same thread, also between two polls", async () => {
  const h = host(file(QA));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  await finish(h);
  h.jira.move(t, "100");
  h.jira.move(t, "101");
  await h.tick();
  assert.equal(h.started.length, 2);
  assert.match(h.started[1].message, /round 2/);
  assert.deepEqual([h.sent[1].text, h.sent[1].threadId], ["Back in the status (round 2).", "m1"]);
});

test("moving between two statuses of the rule is no new entry, and names work like IDs", async () => {
  const h = host(file(QA.replace("[101]", '["ready for qa", QA]')));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  assert.equal(h.started.length, 0, "the pretend search is exact about names, as a check of the test itself");
  h.rules = file(QA.replace("[101]", '["Ready for QA", QA]'));
  h.jira.move(t, "100");
  await h.tick();
  h.jira.move(t, "101");
  await h.tick();
  await finish(h);
  h.jira.move(t, "102");
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("another change to a ticket in the status starts nothing", async () => {
  const h = host(file(QA));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  await finish(h);
  h.jira.label(t, ["x"]);
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("a ticket that qualifies later, while it is in the status, starts then", async () => {
  const h = host(file(QA.replace("statuses: [101]", "statuses: [101]\n    labels: [agent]")));
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  h.jira.label(t, ["agent"]);
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("taking the label off and putting it back asks for another round", async () => {
  const h = host(file(LABELLED));
  await h.tick();
  const t = h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  assert.match(h.started[0].message, /started to match this rule's filter/);
  await finish(h);
  h.jira.label(t, []);
  await h.tick();
  h.jira.label(t, ["agent"]);
  await h.tick();
  assert.equal(h.started.length, 2);
  assert.equal(h.sent[1].text, "Matches again (round 2).");
});

test("moving a ticket to and fro starts one run, before it and during it", async () => {
  const S = 1000;
  const h = host(file(QA), { maxInFlight: 5 });
  const wait = async (ms) => { for (let d = 0; d < ms; d += 5 * S) await h.tick(5 * S); };
  await wait(20 * S);
  const t = h.jira.create("ACME");
  const bounce = async (away) => { h.jira.move(t, "100"); await wait(away); h.jira.move(t, "101"); await wait(5 * S); };
  h.jira.move(t, "101");
  for (const away of [0, 0, 5 * S, 0, 10 * S, 30 * S, 60 * S]) await bounce(away); // the run starts somewhere in here
  assert.equal(h.started.length, 1);
  assert.equal(h.sent.filter((m) => /does not start a second run/.test(m.text)).length, 1);
  await wait(30 * S);
  h.end();
  await wait(120 * S);
  assert.equal(h.started.length, 1, "and none when it is done");
  await bounce(0);
  await wait(15 * S);
  assert.equal(h.started.length, 2, "asked for again after the run");
});

test("a ticket that was sent back for a while during the run is tested again", async () => {
  const h = host(file(QA));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  h.jira.move(t, "100");
  await h.tick(10 * 60_000);
  h.jira.move(t, "101");
  await h.tick();
  assert.equal(h.started.length, 1);
  await finish(h);
  await h.tick();
  assert.equal(h.started.length, 2);
});

test("a label that is taken off and put back during the run starts no second one", async () => {
  const h = host(file(LABELLED));
  await h.tick();
  const t = h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  h.jira.label(t, []);
  await h.tick();
  h.jira.label(t, ["agent"]);
  await h.tick();
  await finish(h);
  for (let i = 0; i < 3; i += 1) await h.tick();
  assert.equal(h.started.length, 1);
});

test("a ticket that stays in the status for weeks, with comments and restarts, runs once", async () => {
  const h = host(file(QA));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  await h.tick();
  await finish(h);
  for (let day = 0; day < 60; day += 1) {
    t.updated = h.clock; // someone comments
    if (day % 7 === 0) h.boot();
    await h.tick(24 * 3_600_000);
  }
  assert.equal(h.started.length, 1);
});

test("fifteen seconds without the label are enough for another round", async () => {
  const S = 1000;
  for (const away of [15 * S, 60 * S]) {
    for (let offset = 0; offset < 10 * S; offset += 5 * S) { // at any moment between two polls
      const h = host(file(LABELLED));
      const pass = async (ms) => { for (let d = 0; d < ms; d += 5 * S) await h.tick(5 * S); };
      await h.tick(0);
      const t = h.jira.create("ACME", { labels: ["agent"] });
      await pass(65 * S);
      h.end();
      await pass(60 * S + offset);
      h.jira.label(t, []);
      await pass(away);
      h.jira.label(t, ["agent"]);
      await pass(15 * S);
      assert.equal(h.started.length, 2, `${away / S} s away, ${offset / S} s after a poll`);
    }
  }
});

test("a ticket that drops out of the search for a moment is no new work", async () => {
  const h = host(file(LABELLED));
  await h.tick();
  const t = h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  await finish(h);
  h.jira.lag.add(t.id);
  for (let i = 0; i < 10; i += 1) await h.tick();
  h.jira.lag.clear();
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("losing access looks like an empty list, and must not start everything again later", async () => {
  const h = host(file(LABELLED, INTAKE), { maxInFlight: 5 });
  await h.tick();
  h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  h.end();
  await h.tick();
  h.jira.blind = true; // every search answers with nothing now, and no error
  for (let i = 0; i < 5; i += 1) await h.tick();
  const missed = h.jira.create("DESK", { form: "25" });
  await h.tick(30 * 60_000);
  assert.match(h.paused()[0], /\*\*\[labelled\]\*\* Nothing to watch\nJira does not accept this rule's filter, so it finds nothing\. The value 'ACME' does not exist/);
  h.jira.blind = false;
  await h.tick();
  assert.equal(h.started.length, 2, "only the ticket that was created in the meantime");
  assert.match(h.started[1].message, new RegExp(missed.key));
});

test("the ticket is asked for again just before the start, past the search index", async () => {
  const h = host(file(QA), { maxInFlight: 1 });
  await h.tick();
  const [a, b] = [h.jira.create("ACME"), h.jira.create("ACME")];
  h.jira.move(a, "101");
  h.clock += 1000;
  h.jira.move(b, "101");
  await h.tick();
  h.jira.move(b, "103"); // done by a person while it waited
  h.end();
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 1);
  assert.ok(h.jira.calls.some((c) => c.query.get("reconcileIssues") === a.id));
});

test("a deleted ticket is dropped", async () => {
  const h = host(file(QA));
  await h.tick();
  const t = h.jira.create("ACME");
  h.jira.move(t, "101");
  h.startDown = true;
  await h.tick();
  h.startDown = false;
  h.jira.tickets = [];
  await h.tick(5 * 60_000);
  assert.equal(h.started.length, 0);
  assert.equal(h.failures.at(-1), "ok");
});

test("new tickets start by form, oldest first, and older ones are left alone", async () => {
  const h = host(file(INTAKE));
  h.jira.create("DESK", { form: "25" });
  await h.tick();
  await h.tick();
  assert.equal(h.started.length, 0);
  h.jira.create("DESK", { form: "26" });
  h.jira.create("DESK");
  const first = h.jira.create("DESK", { form: "25" });
  h.clock += 1000;
  h.jira.create("DESK", { form: "25" });
  await h.tick();
  assert.match(h.started[0].message, new RegExp(`${first.key} is new`));
  await finish(h);
  await finish(h);
  await h.tick();
  assert.equal(h.started.length, 2);
});

test("a form or label that is set shortly after creation still counts", async () => {
  const h = host(file(INTAKE));
  await h.tick();
  const t = h.jira.create("DESK");
  for (let i = 0; i < 5; i += 1) await h.tick();
  t.form = "25";
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("new tickets are not lost while a limit holds them back or the Gateway is down", async () => {
  const h = host(file(INTAKE), { maxRunsPerRulePerDay: 1 });
  await h.tick();
  for (let i = 0; i < 3; i += 1) h.jira.create("DESK", { form: "25" });
  const ran = async () => { await h.tick(); h.end(); await h.tick(); return h.started.length; };
  assert.equal(await ran(), 1);
  assert.equal(await ran(), 1);
  h.clock += 24 * 3_600_000;
  h.boot();
  assert.equal(await ran(), 2);
  h.jira.create("DESK", { form: "25" });
  h.clock += 24 * 3_600_000;
  h.boot();
  assert.equal(await ran(), 3);
  h.clock += 24 * 3_600_000;
  assert.equal(await ran(), 4);
  h.clock += 24 * 3_600_000;
  assert.equal(await ran(), 4);
});

test("once nothing waits, the search for new tickets starts ten minutes back", async () => {
  const h = host(file(INTAKE));
  for (let i = 0; i < 30; i += 1) await h.tick();
  const last = h.jira.calls.filter((c) => /created >=/.test(c.query.get("jql") ?? "")).at(-1);
  assert.match(last.query.get("jql"), /created >= "-1[123]m"/);
});

test("an import of many tickets is read to the end", async () => {
  const h = host(file(INTAKE), { maxInFlight: 2000, maxRunsPerRulePerDay: 5000 });
  h.jira.pageSize = 2;
  await h.tick();
  for (let i = 0; i < 50; i += 1) h.jira.create("DESK", { form: i % 2 ? "25" : "26" });
  await h.tick();
  assert.deepEqual([h.started.length, h.paused().length], [25, 0]);
});

test("a large import for the rule is worked through in portions, without reading all of it each time", async () => {
  const h = host(file(INTAKE), { maxInFlight: 1000, maxRunsPerRulePerDay: 5000 });
  h.jira.pageSize = 2;
  await h.tick();
  for (let i = 0; i < 180; i += 1) h.jira.create("DESK", { form: "25" });
  const before = h.jira.calls.length;
  await h.tick();
  const searches = h.jira.calls.slice(before).filter((c) => /created >=/.test(c.query.get("jql") ?? "")).length;
  assert.equal(searches, 25, "two on a page here, up to fifty that wait");
  for (let i = 0; i < 30; i += 1) { for (const id of Object.keys(h.runs)) h.runs[id] = "ok"; await h.tick(); }
  assert.deepEqual([h.started.length, h.paused().length], [180, 0]);
});

test("an import that is too large is announced, and does not stop the rule for good", async () => {
  const h = host(file(INTAKE), { maxInFlight: 2000, maxRunsPerRulePerDay: 5000 });
  h.jira.pageSize = 1; // 100 pages of one ticket
  await h.tick();
  for (let i = 0; i < 150; i += 1) h.jira.create("DESK", { form: "26" }); // none of them for this rule
  await h.tick();
  assert.match(h.paused()[0], /Too many new tickets\nMore than 10000 tickets came in at once\. .* I may miss some\./);
  for (let i = 0; i < 15; i += 1) { for (const id of Object.keys(h.runs)) h.runs[id] = "ok"; await h.tick(); }
  const later = h.jira.create("DESK", { form: "25" });
  await h.tick();
  assert.match(h.started.at(-1).message, new RegExp(later.key));
});

test("a filter that matches more than can be read is announced, and nothing counts as gone", async () => {
  const h = host(file(LABELLED), { maxInFlight: 100 });
  h.jira.pageSize = 1;
  await h.tick();
  for (let i = 0; i < 12; i += 1) h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  assert.match(h.paused()[0], /Too many tickets\nMore than 1000 tickets match this rule/);
  assert.equal(h.started.length, 10);
});

test("a ticket that falls off a list that was cut short is not taken as gone", async () => {
  const h = host(file(LABELLED), { maxInFlight: 100 });
  h.jira.pageSize = 1;
  await h.tick();
  const own = h.jira.create("ACME", { labels: ["agent"] });
  await h.tick();
  await finish(h);
  const others = Array.from({ length: 10 }, () => h.jira.create("ACME", { labels: ["agent"] }));
  h.jira.tickets = [...others, own];
  for (let i = 0; i < 4; i += 1) await h.tick();
  h.jira.tickets = [own];
  await h.tick();
  await h.tick();
  assert.equal(h.started.filter((r) => r.message.includes(own.key)).length, 1);
});

test("mistakes that Jira keeps quiet about are announced", async () => {
  for (const [rule, why] of [
    [QA.replace("[101]", "[555]"), /The value '555' does not exist|can have the status "555"/],
    [QA.replace("[101]", '["No such"]'), /No ticket in `ACME` can have the status "No such"\./],
    [QA.replace("[101]", "[900]"), /No ticket in `ACME` can have the status "900"/],
    [LABELLED.replace("labels: [agent]", 'jql: "nofield = 1"'), /Field 'nofield' does not exist/],
    [LABELLED.replace("labels: [agent]", 'jql: "labels agent"'), /Expecting operator but got 'agent'/], // the search refuses this one with a 400
    [INTAKE.replace("request_types: [25]", 'jql: "labels agent"'), /Expecting operator but got 'agent'/],
    [INTAKE.replace("[25]", "[99]"), /Check the form\nI can't find the form `99` in `DESK`/],
  ]) {
    const h = host(file(rule));
    await h.tick();
    await h.tick();
    assert.equal(h.paused().length, 1, rule);
    assert.match(h.paused()[0], why);
  }
  const h = host(file(QA));
  h.jira.projects = [];
  await h.tick();
  assert.match(h.paused()[0], /The value 'ACME' does not exist/, "a missing project is named, not reported as HTTP 404");
});

test("a rule that is repaired in Jira starts working by itself, and leaves alone what is there", async () => {
  const h = host(file(QA));
  h.jira.usedStatuses = ["100"];
  const t = h.jira.create("ACME", { status: "101" });
  await h.tick();
  assert.equal(h.paused().length, 1);
  h.jira.usedStatuses = ["100", "101"];
  await h.tick(5 * 60_000);
  assert.equal(h.started.length, 0);
  assert.equal(Object.keys(h.engine.state.notices).length, 0);
  h.jira.move(t, "100");
  h.jira.move(t, "101");
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("without the permission to look up forms, the rule still works", async () => {
  const h = host(file(INTAKE));
  h.jira.formScope = false;
  await h.tick();
  h.jira.create("DESK", { form: "25" });
  await h.tick();
  assert.deepEqual([h.started.length, h.paused().length], [1, 0]);
});

test("a rule's own JQL cannot reach another project", async () => {
  const h = host(file(LABELLED.replace("labels: [agent]", 'jql: "a = 1 OR project = OTHER"')));
  await h.tick();
  h.jira.create("OTHER");
  await h.tick();
  assert.equal(h.started.length, 0);
});

test("the summary can be kept out of the channel, and is not even read then", async () => {
  const h = host(file(`${INTAKE}\n    show_summary: false`));
  await h.tick();
  const t = h.jira.create("DESK", { form: "25", summary: "Private matter" });
  await h.tick();
  assert.deepEqual(h.texts(), [`🆕 **[intake]** [${t.key}](<${SITE}/browse/${t.key}>)`]);
  assert.ok(h.jira.calls.every((c) => !(c.query.get("fields") ?? "").includes("summary")));
  assert.doesNotMatch(h.saved + h.logs.join(), /Private/);
});

test("the summary is shown and never saved", async () => {
  const h = host(file(QA));
  await h.tick();
  h.jira.move(h.jira.create("ACME", { summary: "Very special words" }), "101");
  await h.tick();
  assert.match(h.texts()[0], /Very special words/);
  assert.doesNotMatch(h.saved + h.logs.join() + JSON.stringify(h.started), /Very special/);
});

test("answers that make no sense change nothing", async () => {
  const h = host(file(QA));
  await h.tick();
  const before = JSON.stringify(h.engine.state.watches);
  for (const body of ["not json", "null", "{}", '{"issues":[{"id":"1","key":"../x","fields":{}}]}', '{"issues":[{"id":"1","key":"ACME-1","fields":{"created":"soon"}}]}']) {
    h.jira.badBody = body;
    await h.tick();
    assert.equal(JSON.stringify(h.engine.state.watches), before, body);
  }
  await h.tick(11 * 60_000);
  assert.match(h.paused()[0], /Jira problem\nI can't get what I need from Jira \(an answer that cannot be read\)/);
});

test("an expired token is named", async () => {
  const h = host(file(QA));
  h.jira.down = 401;
  await h.tick();
  await h.tick(11 * 60_000);
  assert.match(h.paused()[0], /the token is not accepted\. Has it expired\?/);
});

test("when Jira asks for a pause, nothing is sent until it is over", async () => {
  const h = host(file(QA));
  await h.tick();
  h.jira.down = 429;
  h.jira.retryAfter = 300;
  await h.tick();
  const { length } = h.jira.calls;
  h.jira.down = 0;
  await h.tick();
  await h.tick();
  assert.equal(h.jira.calls.length, length);
  await h.tick(300_000);
  assert.ok(h.jira.calls.length > length);
});

test("Jira is asked for English, because its words end up in the channel", async () => {
  const h = host(file(QA));
  await h.tick();
  assert.ok(h.jira.calls.length > 0 && h.jira.calls.every((c) => c.headers["Accept-Language"] === "en"));
});

test("many tickets that leave at once are looked up in parts, also when some were deleted", async () => {
  const h = host(file(LABELLED), { maxRunsPerRulePerDay: 500, maxInFlight: 500 });
  await h.tick();
  const all = Array.from({ length: 120 }, () => h.jira.create("ACME", { labels: ["agent"] }));
  await h.tick();
  for (const id of Object.keys(h.runs)) h.runs[id] = "ok";
  await h.tick();
  assert.equal(h.started.length, 120);
  h.jira.lag.add(all[0].id); // still there, only missing from the index
  h.jira.tickets = h.jira.tickets.filter((t) => t !== all[1] && t !== all[70]);
  for (const t of all.slice(2)) h.jira.label(t, []);
  await h.tick();
  assert.deepEqual(Object.keys(Object.values(h.engine.state.watches)[0].data.known), [all[0].id]);
  assert.equal(h.failures.at(-1), "ok");
});

test("a quiet rule costs two calls for each poll", async () => {
  const h = host(file(QA));
  h.jira.move(h.jira.create("ACME"), "101");
  await h.tick();
  const { length } = h.jira.calls;
  for (let i = 0; i < 10; i += 1) await h.tick();
  assert.equal(h.jira.calls.length - length, 20);
});

const S = 1000;
const wait = async (h, ms) => { for (let d = 0; d < ms; d += 5 * S) await h.tick(5 * S); };

test("a ticket in the status that loses its label for a while and gets it back runs again", async () => {
  for (const away of [30 * S, 6 * 60 * S, 24 * 60 * 60 * S]) {
    const h = host(file(QA.replace("statuses: [101]", "statuses: [101]\n    labels: [agent]")));
    await wait(h, 20 * S);
    const t = h.jira.create("ACME", { labels: ["agent"] });
    h.jira.move(t, "101");
    await wait(h, 30 * S);
    h.end();
    await wait(h, 30 * S);
    h.jira.label(t, []);
    await wait(h, Math.min(away, 10 * 60 * S));
    if (away > 10 * 60 * S) await h.tick(away);
    h.jira.label(t, ["agent"]);
    await wait(h, 60 * S);
    assert.equal(h.started.length, 2, `${away / S} s without the label`);
  }
});

test("a label that was off for a while during the run earns another one", async () => {
  const h = host(file(QA.replace("statuses: [101]", "statuses: [101]\n    labels: [agent]")));
  await wait(h, 20 * S);
  const t = h.jira.create("ACME", { labels: ["agent"] });
  h.jira.move(t, "101");
  await wait(h, 30 * S);
  h.jira.label(t, []);
  await wait(h, 6 * 60 * S);
  h.jira.label(t, ["agent"]);
  await wait(h, 20 * S);
  assert.equal(h.started.length, 1);
  h.end();
  await wait(h, 30 * S);
  assert.equal(h.started.length, 2);
});

test("with more matches than can be read, what matched before the rule went live is still left alone", async () => {
  const h = host(file(LABELLED), { maxInFlight: 100 });
  h.jira.pageSize = 1; // ten pages of one ticket
  const old = Array.from({ length: 15 }, () => h.jira.create("ACME", { labels: ["agent"] }));
  await wait(h, 30 * S);
  assert.match(h.paused()[0], /Not started yet\nMore than 1000 tickets match this rule, so I can't tell which ones are new\. Nothing starts until fewer do\./);
  h.jira.label(old[0], []); // one of the first ten leaves, so the eleventh moves up
  await wait(h, 30 * S);
  assert.equal(h.started.length, 0);
  for (const t of old.slice(1, 8)) h.jira.label(t, []);
  await wait(h, 30 * S);
  h.jira.create("ACME", { labels: ["agent"] });
  await wait(h, 30 * S);
  assert.equal(h.started.length, 1, "live as soon as the whole list was read, for what comes from then on");
});

test("a ticket that enters a crowded status is found, because the last change comes first", async () => {
  const h = host(file(QA), { maxInFlight: 100 });
  h.jira.pageSize = 1;
  const old = Array.from({ length: 30 }, () => h.jira.create("ACME"));
  for (const t of old) h.jira.move(t, "101");
  await wait(h, 20 * S);
  const t = h.jira.create("ACME");
  h.clock += S;
  h.jira.move(t, "101");
  await wait(h, 20 * S);
  assert.equal(h.started.length, 1);
  assert.match(h.started[0].message, new RegExp(t.key));
  h.jira.label(old[3], ["x"]); // a comment on an old one brings it to the top, and that is no entry
  await wait(h, 20 * S);
  assert.equal(h.started.length, 1);
});

test("a ticket that waits is not dropped when Jira answers with nothing for a moment", async () => {
  const h = host(file(INTAKE));
  await h.tick();
  h.jira.create("DESK", { form: "25" });
  h.clock += 1000;
  h.jira.create("DESK", { form: "25" });
  await h.tick();
  h.end();
  h.jira.blind = true; // the account loses its access
  await h.tick(5 * S); // the first run ends, and the second ticket is next, on a pass without a poll
  h.jira.blind = false;
  for (let i = 0; i < 5; i += 1) await h.tick();
  assert.equal(h.started.length, 2);
});

test("a run that fails while access is lost is tried again when access is back", async () => {
  const h = host(file(QA));
  await wait(h, 20 * S);
  h.jira.move(h.jira.create("ACME"), "101");
  await wait(h, 20 * S);
  h.jira.blind = true;
  h.end("error");
  await wait(h, 30 * S);
  h.jira.blind = false;
  await wait(h, 5 * 60 * S);
  assert.equal(h.started.length, 2);
  assert.ok(!h.paused().some((t) => /no longer applies/.test(t)));
});

test("access that is lost in the middle of a poll makes no ticket count as gone", async () => {
  const h = host(file(LABELLED));
  const t = h.jira.create("ACME", { labels: ["agent"] }); // matched before the rule went live
  await wait(h, 20 * S);
  h.jira.lag.add(t.id); // missing from the list, so it is asked for by itself
  let searches = 0;
  h.jira.onSearch = () => { searches += 1; h.jira.blind = searches > 1; }; // and just then the access is gone
  await wait(h, 10 * S);
  assert.ok(searches > 1);
  h.jira.onSearch = undefined;
  h.jira.blind = false;
  h.jira.lag.clear();
  await wait(h, 60 * S);
  assert.equal(h.started.length, 0);
});

test("new tickets are not lost while the rule is refused for a moment", async () => {
  const h = host(file(INTAKE));
  await h.tick();
  h.rules = file(INTAKE.replace("request_types", "request_type"));
  await h.tick();
  h.jira.create("DESK", { form: "25" });
  await h.tick(3_600_000);
  assert.equal(h.started.length, 0);
  h.rules = file(INTAKE);
  await h.tick();
  assert.equal(h.started.length, 1);
});

test("a history without an end is given up on", async () => {
  const h = host(file(QA));
  await h.tick();
  h.jira.endless = true;
  h.jira.move(h.jira.create("ACME"), "101");
  await h.tick();
  assert.equal(h.started.length, 0);
  assert.ok(h.logs.some((l) => /a history without an end/.test(l)));
});
