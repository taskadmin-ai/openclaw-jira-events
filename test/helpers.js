import { testHost } from "openclaw-events-core/testing";
import { createJira } from "../src/jira.js";
import { parseRules } from "../src/rules.js";
import { resolveSettings } from "../src/settings.js";
import { createJiraSource } from "../src/source.js";

export const SITE = "https://acme.atlassian.net";
export const CLOUD = "00000000-0000-4000-8000-000000000000";
export const HOST = { siteUrl: SITE, cloudId: CLOUD, jiraToken: "t", allowedProjects: ["ACME", "DESK"], rulesFile: "/x" };

export const QA = `
  - name: qa-ready
    event: ticket_entered_status
    projects: [ACME]
    statuses: [101]
    instructions: Test it.`;
export const INTAKE = `
  - name: intake
    event: ticket_created
    projects: [DESK]
    request_types: [25]
    instructions: Triage it.`;
export const LABELLED = `
  - name: labelled
    event: ticket_matched
    projects: [ACME]
    labels: [agent]
    instructions: Look at it.`;
export const file = (...rules) => `version: 1\nreport_to: slack:channel:C1\nrules:${rules.join("")}\n`;

const NAMES = { 100: "To Do", 101: "Ready for QA", 102: "QA", 103: "Done", 900: "Somewhere else" };

/**
 * A pretend Jira. Like the real one, its search finds nothing for a name that does not exist
 * and says nothing about it. Only the strict check does.
 */
export function fakeJira(clock) {
  let nextId = 1000;
  let nextChange = 5000;
  const jira = {
    tickets: [], calls: [], down: 0, retryAfter: 0, headers: {}, blind: false, formScope: true, forms: { DESK: ["25", "26"] },
    projects: ["ACME", "DESK"], usedStatuses: ["100", "101", "102", "103"], pageSize: 100, lag: new Set(), badBody: undefined,
    create(project, more = {}) {
      nextId += 1;
      const at = clock();
      const t = { id: String(nextId), key: `${project}-${nextId}`, status: "100", labels: [], summary: "A summary", created: at, updated: at, changes: [], ...more };
      jira.tickets.push(t);
      return t;
    },
    move(t, to) {
      nextChange += 1;
      t.changes.push({ id: String(nextChange), created: clock(), items: [{ field: "status", fieldId: "status", from: t.status, fromString: NAMES[t.status], to, toString: NAMES[to] }] });
      t.status = to;
      t.updated = clock();
    },
    label(t, labels) { t.labels = labels; t.updated = clock(); },
  };
  const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
  const listed = (jql, field) => {
    const m = new RegExp(`(?:^|AND |\\()${field} in \\(([^)]*)\\)`).exec(jql);
    return m ? m[1].split(", ").map((v) => v.replace(/^"|"$/g, "")) : undefined;
  };
  const errorsIn = (jql) => {
    if (makesNoSense(jql)) return ["Error in the JQL Query: Expecting operator but got 'agent'."];
    if (jira.blind) return listed(jql, "project").map((p) => `The value '${p}' does not exist for the field 'project'.`);
    return [
      ...listed(jql, "project").filter((p) => !jira.projects.includes(p)).map((p) => `The value '${p}' does not exist for the field 'project'.`),
      ...(listed(jql, "status") ?? []).filter((s) => !NAMES[s] && !Object.values(NAMES).includes(s)).map((s) => `The value '${s}' does not exist for the field 'status'.`),
      ...(jql.includes("nofield") ? ["Field 'nofield' does not exist or you do not have permission to view it."] : []),
    ];
  };
  /** What the real search refuses with a 400. For a name that does not exist it stays quiet. */
  const makesNoSense = (jql) => /\blabels agent\b/.test(jql);
  const find = (jql, sure) => {
    if (errorsIn(jql).length) return [];
    const projects = listed(jql, "project");
    const statuses = listed(jql, "status");
    const labels = listed(jql, "labels");
    const ids = /AND id in \(([\d, ]+)\)/.exec(jql)?.[1].split(", ");
    const minutes = /created >= "-(\d+)m"/.exec(jql)?.[1];
    return jira.tickets.filter((t) => (projects.includes(t.key.split("-")[0]) || /\bOR\b/.test(jql)) &&
      (!statuses || statuses.includes(t.status) || statuses.includes(NAMES[t.status])) &&
      (!labels || t.labels.some((l) => labels.includes(l))) &&
      (!ids || ids.includes(t.id)) && (!minutes || t.created >= clock() - Number(minutes) * 60_000) &&
      (sure.includes(t.id) || !jira.lag.has(t.id)));
  };
  jira.fetch = async (url, init) => {
    const { pathname, searchParams, origin } = new URL(url);
    const path = pathname.replace(`/ex/jira/${CLOUD}`, "");
    jira.calls.push({ method: init.method, path, origin, headers: init.headers, query: searchParams });
    const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
    if (jira.down) return reply({}, jira.down, jira.retryAfter ? { "retry-after": String(jira.retryAfter) } : {});
    if (jira.badBody !== undefined) return new Response(jira.badBody, { status: 200 });
    let m;
    if (path === "/rest/api/3/search/jql") {
      const jql = searchParams.get("jql");
      const sure = searchParams.getAll("reconcileIssues");
      if (sure.length > 50 || makesNoSense(jql)) return reply({ errorMessages: ["Error in the JQL Query"] }, 400);
      if (sure.some((id) => !jira.tickets.some((t) => t.id === id))) return reply({}, 404);
      jira.onSearch?.();
      const found = find(jql, sure);
      if (/ORDER BY created ASC/.test(jql)) found.sort((a, b) => a.created - b.created);
      if (/ORDER BY updated DESC/.test(jql)) found.sort((a, b) => b.updated - a.updated);
      const from = Number(searchParams.get("nextPageToken") ?? 0);
      const page = found.slice(from, from + jira.pageSize);
      const more = from + jira.pageSize < found.length;
      return reply({
        issues: page.map((t) => ({ id: t.id, key: t.key, fields: Object.fromEntries(searchParams.get("fields").split(",").map((f) => [f,
          f === "customfield_77" ? (t.form ? { requestType: { id: t.form, name: "A form" } } : null) : f === "created" || f === "updated" ? iso(t[f]) : t[f]])) })),
        isLast: !more, ...(more ? { nextPageToken: String(from + jira.pageSize) } : {}),
      });
    }
    if (path === "/rest/api/3/jql/parse") {
      const [query] = JSON.parse(init.body).queries;
      return reply({ queries: [{ query, errors: errorsIn(query) }] });
    }
    if (path === "/rest/api/3/changelog/bulkfetch") {
      const { issueIdsOrKeys } = JSON.parse(init.body);
      // Newest first, as seen on a real site. The order is not to be relied on.
      if (jira.endless) return reply({ issueChangeLogs: [], nextPageToken: "more" });
      return reply({ issueChangeLogs: jira.tickets.filter((t) => issueIdsOrKeys.includes(t.id) && t.changes.length).map((t) => ({ issueId: t.id, changeHistories: [...t.changes].reverse() })) });
    }
    if (path === "/rest/api/3/field") return reply([{ id: "summary", schema: { system: "summary" } }, { id: "customfield_77", schema: { custom: "com.atlassian.servicedesk:vp-origin" } }]);
    if ((m = /^\/rest\/api\/3\/project\/(\w+)\/statuses$/.exec(path))) return jira.projects.includes(m[1]) ? reply([{ name: "Task", statuses: jira.usedStatuses.map((id) => ({ id, name: NAMES[id] })) }]) : reply({}, 404);
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/(\w+)\/requesttype\/(\d+)$/.exec(path))) return !jira.formScope ? reply({}, 401) : jira.forms[m[1]]?.includes(m[2]) ? reply({ id: m[2] }) : reply({}, 404);
    throw new Error(`unexpected call ${path}`);
  };
  return jira;
}

export function host(rules, config = {}, options = {}) {
  let h;
  const jira = fakeJira(() => h.clock);
  const settings = resolveSettings({ ...HOST, ...config }, {});
  h = testHost({
    id: "jira-events", rules, settings, parse: (source) => parseRules(source, settings.allowedProjects), ...options,
    createAdapter: (now) => createJiraSource({ jira: createJira({ ...settings, fetchImpl: jira.fetch, now }), siteUrl: settings.siteUrl, now }),
  });
  return Object.assign(h, { jira });
}
