// What a Jira rule can say, and the JQL it becomes.

import { createHash } from "node:crypto";
import { parseRulesFile, stringList } from "openclaw-events-core";
import { PROJECT } from "./settings.js";

/**
 * @typedef {"ticket_created" | "ticket_entered_status" | "ticket_matched"} EventName
 * @typedef {{
 *   projects: string[], statuses: string[], types: string[], labels: string[], components: string[],
 *   assignees: string[], parents: string[], requestTypes: string[], fields: Array<[string, string[]]>, jql: string, showSummary: boolean,
 * }} JiraFields every list means "any of these", and an empty one means "does not matter"
 * @typedef {import("openclaw-events-core").Rule<JiraFields>} Rule
 */

const FILTERS = ["statuses", "types", "labels", "components", "assignees", "parents", "request_types", "fields", "jql"];
const FIELDS = ["projects", ...FILTERS, "show_summary"];
/** @type {Record<EventName, { icon: string, fields: string[] }>} */
export const EVENTS = {
  ticket_created: { icon: "🆕", fields: FIELDS },
  ticket_entered_status: { icon: "📥", fields: FIELDS },
  ticket_matched: { icon: "🎯", fields: FIELDS },
};

const MAX_ENTRIES = 50;
const MAX_FIELDS = 20;
const MAX_JQL = 2000;
const NUMBER = /^[1-9][0-9]{0,18}$/;
/** A name as people type it in Jira. It is always quoted, so what matters is that it is one line. */
const NAME = /^(?!\s)[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,255}(?<!\s)$/u;
const LABEL = /^[^\s\p{Cc}\p{Cf}]{1,255}$/u;
const CUSTOM_FIELD = /^customfield_([0-9]{1,10})$/;
const ACCOUNT = /^(?:me|none|[A-Za-z0-9:_-]{10,128})$/;
export const TICKET = /^([A-Z][A-Z0-9_]{1,49})-[1-9][0-9]{0,9}$/;

/** @param {string} value */
const quote = (value) => `"${value.replace(/[\\"]/g, "\\$&")}"`;

/**
 * Why a piece of JQL cannot be used inside the rule's own, or undefined when it can. It is put
 * in brackets, so it must not be able to close them: `x) OR (y` would undo every other setting.
 * @param {string} jql
 */
export function jqlProblem(jql) {
  if (jql.length > MAX_JQL) return `\`jql\` is longer than ${MAX_JQL} characters`;
  if (/[\p{Cf}\p{Zl}\p{Zp}]|(?![\t\n\r])\p{Cc}/u.test(jql)) return "`jql` holds an invisible character";
  let depth = 0;
  let outside = "";
  for (let i = 0; i < jql.length; i += 1) {
    const c = jql[i];
    if (c === "\\") return "`jql` has a backslash outside quotes";
    if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < jql.length && jql[end] !== c) end += jql[end] === "\\" ? 2 : 1;
      if (end >= jql.length) return "`jql` has a quote that is never closed";
      i = end;
      outside += " q ";
      continue;
    }
    if (c === "(") depth += 1;
    if (c === ")") depth -= 1;
    if (depth < 0) break;
    outside += c;
  }
  if (depth !== 0) return "`jql` has brackets that do not match";
  if (/\border\s+by\b/i.test(outside)) return "`jql` cannot have an ORDER BY";
  return undefined;
}

/** @param {unknown} value @param {string} field @param {(v: string | number) => boolean} ok @param {string} example @returns {{ list: string[], error?: undefined } | { error: string, list?: undefined }} */
function mixedList(value, field, ok, example) {
  if (!Array.isArray(value) || value.length === 0) return { error: `\`${field}\` must be a list with at least one entry` };
  if (!value.every((v) => (typeof v === "string" || typeof v === "number") && ok(v))) return { error: `\`${field}\` has an entry that is not valid. ${example}` };
  return { list: [...new Set(value.map(String))] };
}

/**
 * `fields`: any other field by its name, or by its ID when two fields share a name. Whether a
 * field and its values exist is for Jira to say, on the first poll.
 * @param {unknown} value @returns {{ fields: Array<[string, string[]]>, error?: undefined } | { error: string, fields?: undefined }}
 */
function fieldMap(value) {
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  if (entries.length === 0) return { error: "`fields` must be a list of names, each with its values, for example `Team: [Mobile]`" };
  if (entries.length > MAX_FIELDS) return { error: `\`fields\` has more than ${MAX_FIELDS} entries` };
  /** @type {Array<[string, string[]]>} */ const fields = [];
  for (const [name, values] of entries) {
    if (!NAME.test(name)) return { error: "`fields` has a name that is not valid" };
    const parsed = mixedList(values, "fields", (v) => (typeof v === "number" ? Number.isFinite(v) : NAME.test(v)), "Each field takes a list of values, such as [Mobile]");
    if (parsed.error !== undefined) return { error: parsed.error };
    if (parsed.list.length > MAX_ENTRIES) return { error: `\`fields\` has a field with more than ${MAX_ENTRIES} values` };
    fields.push([name, parsed.list]);
  }
  return { fields };
}

/**
 * @param {any} raw @param {EventName} event @param {string[]} allowedProjects
 * @returns {{ fields: JiraFields, error?: undefined } | { error: string, fields?: undefined }}
 */
function parseFields(raw, event, allowedProjects) {
  const projects = stringList(raw.projects, PROJECT, "projects", "ACME. Keys are in capital letters");
  if (projects.error !== undefined) return { error: projects.error };
  const outside = projects.list.find((key) => !allowedProjects.includes(key));
  if (outside) return { error: `\`${outside}\` is not a project this agent's host allows` };

  /** @type {JiraFields} */
  const fields = {
    projects: projects.list, statuses: [], types: [], labels: [], components: [], assignees: [], parents: [], requestTypes: [], fields: [], jql: "", showSummary: true,
  };
  // A number is an ID and stays the same when the name changes. A name in digits only would be taken for one.
  /** @param {string | number} v */
  const isStatus = (v) => (typeof v === "number" ? NUMBER.test(String(v)) : NAME.test(v) && !/^[0-9]+$/.test(v));
  /** @param {string | number} v */
  const isNumber = (v) => typeof v === "number" && NUMBER.test(String(v));
  const lists = /** @type {const} */ ([
    ["statuses", "statuses", () => mixedList(raw.statuses, "statuses", isStatus, "Use a status ID such as 10001, or a name in quotes")],
    ["types", "types", () => stringList(raw.types, NAME, "types", "Bug")],
    ["labels", "labels", () => stringList(raw.labels, LABEL, "labels", "needs-qa")],
    ["components", "components", () => stringList(raw.components, NAME, "components", "Checkout")],
    ["assignees", "assignees", () => stringList(raw.assignees, ACCOUNT, "assignees", "me, none or an account ID")],
    ["parents", "parents", () => stringList(raw.parents, TICKET, "parents", "ACME-12")],
    ["request_types", "requestTypes", () => mixedList(raw.request_types, "request_types", isNumber, "Use the number of the form, such as 25")],
  ]);
  for (const [setting, field, read] of lists) {
    if (raw[setting] === undefined) continue;
    const parsed = read();
    if (parsed.error !== undefined) return { error: parsed.error };
    if (parsed.list.length > MAX_ENTRIES) return { error: `\`${setting}\` has more than ${MAX_ENTRIES} entries` };
    fields[field] = parsed.list;
  }
  if (raw.fields !== undefined) {
    const parsed = fieldMap(raw.fields);
    if (parsed.error !== undefined) return { error: parsed.error };
    fields.fields = parsed.fields;
  }
  if (raw.jql !== undefined) {
    if (typeof raw.jql !== "string" || raw.jql.trim() === "") return { error: "`jql` must be text" };
    fields.jql = raw.jql.trim();
    const problem = jqlProblem(fields.jql);
    if (problem) return { error: problem };
  }
  if (raw.show_summary !== undefined) {
    if (typeof raw.show_summary !== "boolean") return { error: "`show_summary` must be true or false" };
    fields.showSummary = raw.show_summary;
  }
  if (event === "ticket_entered_status" && fields.statuses.length === 0) return { error: "`statuses` must be a list with at least one entry" };
  if (event === "ticket_matched" && !FILTERS.some((name) => raw[name] !== undefined)) return { error: "`ticket_matched` needs a filter besides `projects`, or every ticket would match" };
  return { fields };
}

/** @param {string} source @param {string[]} allowedProjects */
export function parseRules(source, allowedProjects) {
  return parseRulesFile(source, {
    events: EVENTS,
    parseFields: (raw, event) => parseFields(raw, /** @type {EventName} */ (event), allowedProjects),
  });
}

/**
 * The rule's filter as JQL. The form is not in it: Jira can only search for a form by its
 * name, and names change, so the source compares the number itself.
 * @param {JiraFields} rule
 */
export function filterJql(rule) {
  /** @param {string} field @param {string[]} values */
  const any = (field, values) => (values.length ? [`${field} in (${[...values].sort().join(", ")})`] : []);
  const people = rule.assignees.filter((a) => a !== "none").map((a) => (a === "me" ? "currentUser()" : quote(a)));
  const assignee = [...any("assignee", people), ...(rule.assignees.includes("none") ? ["assignee is EMPTY"] : [])];
  return [
    ...any("project", rule.projects.map(quote)),
    ...any("status", rule.statuses.map((s) => (NUMBER.test(s) ? s : quote(s)))),
    ...any("issuetype", rule.types.map(quote)),
    ...any("labels", rule.labels.map(quote)),
    ...any("component", rule.components.map(quote)),
    ...(assignee.length ? [`(${assignee.join(" OR ")})`] : []),
    ...any("parent", rule.parents),
    // Every value is quoted, numbers too. A bare number would mean the ID of an option.
    ...rule.fields.flatMap(([name, values]) => any(CUSTOM_FIELD.test(name) ? name.replace(CUSTOM_FIELD, "cf[$1]") : quote(name), values.map(quote))).sort(),
    ...(rule.jql ? [`(${rule.jql})`] : []),
  ].join(" AND ");
}

/** Names everything that decides what a rule matches. Not its instructions, icon or channel. @param {Rule} rule */
export function watchIdOf(rule) {
  const what = JSON.stringify([filterJql(rule), [...rule.requestTypes].sort()]);
  return `${rule.event}:${rule.name}:${createHash("sha256").update(what).digest("hex").slice(0, 16)}`;
}
