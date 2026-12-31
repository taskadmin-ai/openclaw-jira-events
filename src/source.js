// Turns Jira's answers into work. Three events, one filter.
//
// Jira's search never says that something in a query does not exist. A misspelled project, a
// status that was deleted, or a token that lost its access all give the same answer as "there
// are no such tickets". So an empty place in a list is only believed after Jira has confirmed,
// in the same poll, that the rule's filter still means something.

import { createHash } from "node:crypto";
import { SourceError, count, label, link, plain, tag } from "openclaw-events-core";
import { TICKET, filterJql, watchIdOf } from "./rules.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A rule that cannot work is looked at again sooner, so a repair in Jira is noticed. */
const RECHECK_MS = 5 * MINUTE;
const PAGE = 100;
/** Pages read in one poll: for the tickets that match now, and for new ones, where an import can bring thousands at once. */
const MAX_PAGES = 10;
const MAX_NEW_PAGES = 100;
/** With this many new tickets waiting, the ones after them can be read later. */
const ENOUGH_WAITING = 50;
/** Pages of history for one question. A ticket changes its status a few times, not thousands. */
const MAX_HISTORY_PAGES = 50;
/** A form can be filled in, and a new ticket can be labelled by an automation, a moment after it was created. */
const SETTLE_MS = 10 * MINUTE;
/** A ticket that is back sooner than this was only moved to and fro. Nobody has fixed anything in between. */
const BOUNCE_MS = 5 * MINUTE;
/** So many tickets can be looked up past the search index in one call. */
const SURE_AT_ONCE = 50;
const FORM_FIELD = "com.atlassian.servicedesk:vp-origin";

/**
 * @typedef {import("./rules.js").Rule} Rule
 * @typedef {import("./rules.js").JiraFields} JiraFields
 * @typedef {import("openclaw-events-core").WatchProblem} WatchProblem
 * @typedef {{ id: string, key: string, created: number, updated: string, title?: string }} Ticket
 * @typedef {{ entry: string, revision: string, at: number, old?: boolean, bounced?: boolean }} Known
 *   a ticket that matches. `entry` names the change that brought it into the status. `old` marks
 *   one that matched already when the rule went live
 */

/** Jira writes 2030-01-15T12:00:00.000+0000, some calls give milliseconds. @param {unknown} value */
function time(value) {
  const ms = typeof value === "number" ? value : Date.parse(String(value).replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  if (!Number.isFinite(ms)) throw new SourceError("Jira returned no usable time", { status: 200, reason: "an answer that cannot be read" });
  return ms;
}

/** @param {string} what */
const unreadable = (what) => new SourceError(`Jira returned ${what}`, { status: 200, reason: "an answer that cannot be read" });

/**
 * The IDs in saved data that can be used in a question. @param {Record<string, unknown>} map
 */
const idsOf = (map) => Object.keys(map).filter((id) => /^[0-9]{1,19}$/.test(id));

/**
 * @param {{ jira: import("./jira.js").Jira, siteUrl: string, now?: () => number }} options
 * @returns {import("openclaw-events-core").Adapter<JiraFields>}
 */
export function createJiraSource({ jira, siteUrl, now: clock = Date.now }) {
  /** When each ticket last changed and which change brought it into the status, by watch. @type {Map<string, Map<string, { updated: string, entry: string, at: number, bounced?: boolean }>>} */
  const entries = new Map();
  /** What was found wrong with a rule's statuses and forms, looked up hourly. @type {Map<string, { at: number, blocking: WatchProblem[], other: WatchProblem[] }>} */
  const checked = new Map();
  /** @type {{ at: number, id: string | undefined } | undefined} */ let formField;

  /** The field that holds a ticket's form. Its number differs from site to site. @param {number} now */
  async function formFieldId(now) {
    if (!formField || now - formField.at >= HOUR) {
      const fields = await jira.get("/rest/api/3/field");
      if (!Array.isArray(fields)) throw unreadable("no list of fields");
      const id = fields.find((f) => f?.schema?.custom === FORM_FIELD)?.id;
      formField = { at: now, id: typeof id === "string" && /^customfield_[0-9]{1,10}$/.test(id) ? id : undefined };
    }
    return formField.id;
  }

  /**
   * The tickets that match a query. `complete` is false when there are more than were read.
   * @param {Rule} rule @param {string} jql @param {{ now: number, sure?: string[], pages?: number, enough?: (tickets: Ticket[]) => boolean }} options `sure` holds
   *   ticket IDs that Jira has to look up in the database instead of its search index. `enough`
   *   says after each page whether the rest is needed now
   */
  async function search(rule, jql, { now, sure, pages = MAX_PAGES, enough }) {
    const form = rule.requestTypes.length ? await formFieldId(now) : undefined;
    const fields = ["created", "updated", ...(rule.showSummary ? ["summary"] : []), ...(form ? [form] : [])].join(",");
    /** @type {Ticket[]} */ const tickets = [];
    /** @type {string | undefined} */ let next;
    let last = 0;
    for (let page = 0; page < pages; page += 1) {
      const query = new URLSearchParams({ jql, fields, maxResults: String(PAGE), ...(next ? { nextPageToken: next } : {}) });
      for (const id of sure ?? []) query.append("reconcileIssues", id);
      const body = await jira.get(`/rest/api/3/search/jql?${query}`);
      if (!Array.isArray(body?.issues)) throw unreadable("no list of tickets");
      for (const issue of body.issues) {
        const project = TICKET.exec(String(issue?.key))?.[1];
        if (!project || !/^[0-9]{1,19}$/.test(String(issue.id))) throw unreadable("a ticket without a usable key");
        const created = time(issue.fields?.created);
        last = Math.max(last, created);
        // The query names the projects too. This holds whatever a rule's own JQL says.
        if (!rule.projects.includes(project)) continue;
        if (rule.requestTypes.length && !(form && rule.requestTypes.includes(String(issue.fields?.[form]?.requestType?.id)))) continue;
        tickets.push({ id: String(issue.id), key: issue.key, created, updated: String(issue.fields?.updated), ...(rule.showSummary ? { title: String(issue.fields?.summary ?? "") } : {}) });
      }
      next = typeof body.nextPageToken === "string" ? body.nextPageToken : undefined;
      if (!next || body.isLast === true) return { tickets, complete: true, stopped: false, last };
      if (enough?.(tickets)) return { tickets, complete: false, stopped: true, last };
    }
    return { tickets, complete: false, stopped: false, last };
  }

  /**
   * Which of these tickets match right now, past the search index.
   * @param {Rule} rule @param {string[]} ids @param {number} now @returns {Promise<Ticket[]>}
   */
  async function lookUp(rule, ids, now) {
    /** @type {Ticket[]} */ const found = [];
    for (let i = 0; i < ids.length; i += SURE_AT_ONCE) {
      const some = ids.slice(i, i + SURE_AT_ONCE);
      try {
        found.push(...(await search(rule, `${filterJql(rule)} AND id in (${some.join(", ")})`, { now, sure: some })).tickets);
      } catch (err) {
        if (!(err instanceof SourceError && err.status === 404)) throw err;
        // One of them was deleted, and Jira does not say which.
        if (some.length > 1) for (const id of some) found.push(...await lookUp(rule, [id], now));
      }
    }
    return found;
  }

  /** What Jira itself has to say about the filter. It names whatever does not exist. @param {Rule} rule @returns {Promise<WatchProblem[]>} */
  async function filterProblems(rule) {
    const body = await jira.ask("/rest/api/3/jql/parse?validation=strict", { queries: [filterJql(rule)] });
    const answer = body?.queries?.[0];
    if (!answer) throw unreadable("no answer about a filter");
    const errors = Array.isArray(answer.errors) ? answer.errors.map(String) : [];
    if (errors.length === 0) return [];
    const text = errors.slice(0, 3).join(" ");
    return [{ id: `filter:${createHash("sha256").update(text).digest("hex").slice(0, 8)}`, reason: `Jira does not accept this rule's filter, so it finds nothing. ${text}` }];
  }

  /**
   * Two mistakes that Jira's own check does not see: a status that exists but not in these
   * projects, and a form that is not there.
   * @param {Rule} rule @param {number} now
   */
  async function placeProblems(rule, now) {
    const id = watchIdOf(rule);
    const known = checked.get(id);
    if (known && now - known.at < (known.blocking.length ? RECHECK_MS : HOUR)) return known;
    /** @type {WatchProblem[]} */ const blocking = [];
    /** @type {WatchProblem[]} */ const other = [];
    const where = rule.projects.map((p) => `\`${p}\``).join(", ");
    if (rule.statuses.length) {
      const used = new Set();
      for (const project of rule.projects) {
        const types = await jira.get(`/rest/api/3/project/${project}/statuses`);
        if (!Array.isArray(types)) throw unreadable("no list of statuses");
        for (const status of types.flatMap((t) => t?.statuses ?? [])) used.add(String(status?.id)).add(String(status?.name).toLowerCase());
      }
      for (const status of rule.statuses) {
        if (!used.has(status.toLowerCase())) blocking.push({ id: `status:${status}`, reason: `No ticket in ${where} can have the status "${status}".` });
      }
    }
    if (rule.requestTypes.length && !(await formFieldId(now))) {
      blocking.push({ id: "forms", reason: "This Jira site has no request types, or I can't see them, so `request_types` finds nothing." });
    } else {
      for (const type of rule.requestTypes) {
        /** @type {boolean | undefined} */ let found = false;
        for (const project of rule.projects) {
          if (found) break;
          try {
            await jira.get(`/rest/servicedeskapi/servicedesk/${project}/requesttype/${type}`);
            found = true;
          } catch (err) {
            if (!(err instanceof SourceError)) throw err;
            // Without this one permission the form cannot be checked, but it can still be compared.
            if (err.status === 401 || err.status === 403) found = undefined;
            else if (err.status !== 404) throw err;
          }
          if (found === undefined) break;
        }
        if (found === false) other.push({ id: `form:${type}`, title: "Check the form", reason: `I can't find the form \`${type}\` in ${where}. The rule stays on, but it may never match.` });
      }
    }
    const result = { at: now, blocking, other };
    checked.set(id, result);
    return result;
  }

  /**
   * The change that brought each ticket into one of the rule's statuses from outside them. Only
   * asked for tickets that have changed since the last time.
   * @param {Rule} rule @param {Ticket[]} tickets
   */
  async function entriesOf(rule, tickets) {
    const id = watchIdOf(rule);
    const known = entries.get(id) ?? new Map();
    const open = tickets.filter((t) => known.get(t.id)?.updated !== t.updated);
    if (open.length > 0) {
      const wanted = new Set(rule.statuses.map((s) => s.toLowerCase()));
      /** @param {any} item @param {"from" | "to"} side */
      const inside = (item, side) => {
        const name = Object.hasOwn(item, `${side}String`) ? String(item[`${side}String`]).toLowerCase() : "";
        return wanted.has(String(item[side])) || (name !== "" && wanted.has(name));
      };
      /** @type {Map<string, Array<{ id: string, at: number, enters: boolean }>>} */ const moves = new Map();
      /** @type {string | undefined} */ let next;
      let pages = 0;
      do {
        if ((pages += 1) > MAX_HISTORY_PAGES) throw unreadable("a history without an end");
        const body = await jira.ask("/rest/api/3/changelog/bulkfetch", {
          issueIdsOrKeys: open.map((t) => t.id), fieldIds: ["status"], maxResults: 1000, ...(next ? { nextPageToken: next } : {}),
        });
        if (!Array.isArray(body?.issueChangeLogs)) throw unreadable("no history");
        for (const log of body.issueChangeLogs) for (const change of log?.changeHistories ?? []) {
          if (!/^[0-9]{1,19}$/.test(String(change?.id))) throw unreadable("a change without an ID");
          const at = time(change.created);
          const crosses = (change.items ?? []).find((/** @type {any} */ i) => i?.fieldId === "status" && inside(i, "to") !== inside(i, "from"));
          if (!crosses) continue;
          const id = String(log.issueId);
          moves.set(id, [...(moves.get(id) ?? []), { id: String(change.id), at, enters: inside(crosses, "to") }]);
        }
        next = typeof body.nextPageToken === "string" ? body.nextPageToken : undefined;
      } while (next);
      for (const t of open) {
        // The order of the answer is not relied on. Two moves in one instant go by their number.
        const mine = (moves.get(t.id) ?? []).sort((a, b) => a.at - b.at || Number(a.id) - Number(b.id));
        const last = mine.findLastIndex((m) => m.enters);
        const entry = mine[last];
        const left = mine[last - 1];
        known.set(t.id, entry
          ? { updated: t.updated, entry: entry.id, at: entry.at, ...(left && entry.at - left.at < BOUNCE_MS ? { bounced: true } : {}) }
          : { updated: t.updated, entry: "created", at: t.created });
      }
    }
    const current = new Set(tickets.map((t) => t.id));
    for (const key of known.keys()) if (!current.has(key)) known.delete(key);
    entries.set(id, known);
    return known;
  }

  /** @param {Rule} rule @param {Ticket} ticket @param {string} revision @param {number} at @param {boolean} [bounced] */
  const candidate = (rule, ticket, revision, at, bounced) => ({
    key: `${rule.event}:${rule.name}:${ticket.id}`, event: rule.event, rule, revision, at,
    url: `${siteUrl}/browse/${ticket.key}`, label: ticket.key, title: ticket.title, data: { id: ticket.id }, ...(bounced ? { bounced } : {}),
  });

  const limit = count(MAX_PAGES * PAGE, "ticket");
  const tooMany = {
    id: "many", title: "Too many tickets", reason: `More than ${limit} match this rule. I only look at the ones that changed last.`,
    next: "Narrow the rule down, for example with a label.",
  };
  const notLive = {
    id: "not-live", title: "Not started yet", reason: `More than ${limit} match this rule, so I can't tell which ones are new. Nothing starts until fewer do.`,
    next: "Narrow the rule down, for example with a label.",
  };

  /**
   * New tickets, oldest first. `cursor` is where the search starts. It stays on the oldest
   * ticket that still waits, so nothing is lost when a limit holds work back or the Gateway
   * is down for a while.
   * @param {Rule} rule @param {{ now: number, watch: import("openclaw-events-core").Watch, isHandled(key: string, revision: string): boolean }} context
   */
  async function pollCreated(rule, { now, watch, isHandled }) {
    const { data } = watch;
    const start = Number(data.start ?? now);
    const cursor = Number(data.cursor ?? now);
    const minutes = Math.ceil((now - cursor) / MINUTE) + 1;
    /** @param {Ticket} t */
    const waits = (t) => t.created >= start && !isHandled(candidate(rule, t, "created", t.created).key, "created");
    // Oldest first, so with enough of them waiting the rest can stay unread for now.
    const { tickets, complete, stopped, last } = await search(rule, `${filterJql(rule)} AND created >= "-${minutes}m" ORDER BY created ASC`,
      { now, pages: MAX_NEW_PAGES, enough: (found) => found.filter(waits).length >= ENOUGH_WAITING });
    const problems = await filterProblems(rule);
    if (problems.length) return { candidates: [], problems };
    const candidates = tickets.filter((t) => t.created >= start).map((t) => candidate(rule, t, "created", t.created));
    const waiting = tickets.filter(waits).map((t) => t.created);
    data.start = start;
    // Jira only searches by the minute, and the search starts up to two minutes early. When the
    // list was cut off, the next one has to start after its end, or it would be the same again.
    // In whole minutes, so the state file is not written again on every poll.
    const upTo = Math.min(now - SETTLE_MS, complete ? Infinity : last + 2 * MINUTE, ...waiting);
    data.cursor = Math.max(cursor, Math.floor(upTo / MINUTE) * MINUTE);
    return { candidates, problems: complete || stopped ? [] : [{
      id: "flood", title: "Too many new tickets", reason: `More than ${count(MAX_NEW_PAGES * PAGE, "ticket")} came in at once. I look at that many at a time, so I may miss some.`,
      next: "Check the newest tickets by hand.",
    }] };
  }

  /**
   * Tickets that match now, and since when. A ticket that leaves and comes back is new work.
   *
   * The ones changed last come first. A ticket that was moved or labelled just now was changed
   * just now, so it is on the first page, however many others match.
   * @param {Rule} rule @param {{ now: number, watch: import("openclaw-events-core").Watch }} context
   */
  async function pollMatching(rule, { now, watch }) {
    const { data } = watch;
    const { tickets, complete } = await search(rule, `${filterJql(rule)} ORDER BY updated DESC`, { now });
    const byStatus = rule.event === "ticket_entered_status" ? await entriesOf(rule, tickets) : undefined;
    // The search index can lag, so a ticket that is missing from a whole list is asked for by itself.
    const listed = new Set(tickets.map((t) => t.id));
    const missing = complete ? idsOf(data.known ?? {}).filter((id) => !listed.has(id)) : [];
    const still = new Set((await lookUp(rule, missing, now)).map((t) => t.id));
    // Last, so that every empty place above was seen before Jira confirmed the filter. Nothing
    // is remembered before this line.
    const problems = await filterProblems(rule);
    if (problems.length) return { candidates: [], problems };

    /** @type {Record<string, Known>} */ const known = (data.known ??= {});
    /** When tickets stopped matching, for as long as that may turn out to be only a moment. @type {Record<string, { at: number, entry: string }>} */
    const left = (data.left ??= {});
    /**
     * What matched before the rule went live is left alone. Which tickets those are is only
     * known once a list was read to its end. Until then a ticket counts as one of them, unless
     * Jira's history says that it came later.
     */
    const live = data.live === true;
    const start = (data.start ??= now);
    const lastPoll = Number(data.lastPoll ?? now);
    for (const [id, l] of Object.entries(left)) if (now - l.at >= BOUNCE_MS) delete left[id];
    for (const t of tickets) {
      const found = byStatus?.get(t.id) ?? { entry: "match", at: now };
      const { entry } = found;
      if (known[t.id]?.entry === entry) continue;
      // With a new entry, Jira's history has the exact times. An entry from before the last poll
      // is no new one: the ticket was in the status all along, and matches the rest only now.
      const back = left[t.id]?.entry === entry;
      const at = back || found.at < lastPoll ? now : found.at;
      const old = !live && !(byStatus && found.at > start);
      const bounced = back || (found.bounced && at === found.at);
      known[t.id] = { entry, revision: `${entry}@${now}`, at, ...(old ? { old: true } : {}), ...(bounced ? { bounced } : {}) };
      delete left[t.id];
    }
    for (const id of missing) {
      if (still.has(id)) continue;
      left[id] = { at: now, entry: known[id]?.entry ?? "" };
      delete known[id];
    }
    if (complete) data.live = true;
    // In whole minutes, so the state file is not written again on every poll.
    data.lastPoll = Math.floor(now / MINUTE) * MINUTE;
    const candidates = tickets.flatMap((t) => {
      const k = known[t.id];
      return k && !k.old ? [candidate(rule, t, k.revision, k.at, k.bounced)] : [];
    });
    return { candidates, problems: complete ? [] : [live || byStatus ? tooMany : notLive] };
  }

  return {
    system: "Jira",
    watchId: watchIdOf,

    async poll(rule, context) {
      try {
        const { blocking, other } = await placeProblems(rule, context.now);
        if (blocking.length) return { candidates: [], problems: blocking };
        const result = rule.event === "ticket_created" ? await pollCreated(rule, context) : await pollMatching(rule, context);
        return { ...result, problems: [...result.problems, ...other] };
      } catch (err) {
        // A project that is not there answers with a 404, and JQL that makes no sense with a 400.
        // Jira's own check says what is wrong in words.
        if (!(err instanceof SourceError && (err.status === 400 || err.status === 404))) throw err;
        const problems = await filterProblems(rule);
        if (problems.length === 0) throw err;
        return { candidates: [], problems };
      }
    },

    async confirm(found) {
      const id = String(found.data?.id);
      if (!/^[0-9]{1,19}$/.test(id)) return undefined;
      const [ticket] = await lookUp(found.rule, [id], clock());
      if (ticket) return candidate(found.rule, ticket, found.revision, found.at);
      // A lost access gives the same empty answer as a ticket that has moved on.
      const [problem] = await filterProblems(found.rule);
      if (problem) throw new SourceError(problem.reason, { status: 200, reason: "Jira does not accept the rule's filter" });
      return undefined;
    },

    openingMessage: (c) => `${tag(c.rule.icon, c.rule.name)} ${link(label(c.label), c.url)}${c.title ? `: ${plain(c.title)}` : ""}`,
    followUpMessage: (c, round) => `${c.event === "ticket_entered_status" ? "Back in the status" : "Matches again"} (round ${round}).`,
    facts(c, { round, attempt }) {
      const what = c.event === "ticket_created" ? "is new" : c.event === "ticket_entered_status" ? "entered a status this rule watches" : "started to match this rule's filter";
      return [`The ticket ${c.url} ${what} (round ${round}, attempt ${attempt}). It may have changed since, so read it first.`];
    },
    isLabel: (name) => TICKET.test(name),
    isUrl: (url) => url.startsWith(`${siteUrl}/browse/`) && TICKET.test(url.slice(`${siteUrl}/browse/`.length)),
  };
}
