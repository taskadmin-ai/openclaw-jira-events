// A small Jira client. It only reads. There is no function in here that could change a ticket.

import { RateLimited, SourceError } from "openclaw-events-core";

const REASONS = /** @type {Record<number, string>} */ ({
  401: "the token is not accepted. Has it expired?",
  403: "the token is not allowed to read this",
});

/**
 * With `email`, the token belongs to a personal account and is used on the site itself.
 * Without it, it belongs to a service account, which goes through Atlassian's gateway.
 *
 * @param {{
 *   siteUrl: string, email?: string, cloudId?: string, jiraToken: string,
 *   fetchImpl?: typeof fetch, now?: () => number, signal?: AbortSignal,
 * }} options `signal` is aborted when the plugin is stopped. A call that is under way then ends at once
 */
export function createJira({ siteUrl, email, cloudId, jiraToken, fetchImpl = fetch, now = Date.now, signal: stopped }) {
  const base = email ? siteUrl : `https://api.atlassian.com/ex/jira/${cloudId}`;
  const authorization = email ? `Basic ${Buffer.from(`${email}:${jiraToken}`).toString("base64")}` : `Bearer ${jiraToken}`;
  let blockedUntil = 0;

  /** @param {string} path @param {{ body?: unknown }} [options] @returns {Promise<any>} */
  async function request(path, { body } = {}) {
    if (blockedUntil > now()) throw new RateLimited("Jira", blockedUntil);
    const timeout = AbortSignal.timeout(30_000);
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: authorization, Accept: "application/json", "User-Agent": "openclaw-jira-events",
          "Accept-Language": "en", // left open, Jira picks a language by itself, and its words are shown in the channel
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual", // the token is for this address and no other
        signal: stopped ? AbortSignal.any([timeout, stopped]) : timeout,
      });
    } catch (err) {
      throw new SourceError(`Jira did not answer (${err instanceof Error ? err.name : "error"})`);
    }
    if (res.status === 429 || (res.status === 503 && res.headers.has("retry-after"))) {
      const seconds = Number(res.headers.get("retry-after"));
      blockedUntil = now() + (seconds > 0 ? seconds : 60) * 1000;
      throw new RateLimited("Jira", blockedUntil);
    }
    if (!res.ok) throw new SourceError(`Jira returned HTTP ${res.status}`, { status: res.status, reason: REASONS[res.status] });
    try {
      return await res.json();
    } catch {
      throw new SourceError("Jira returned something that is not JSON", { status: res.status, reason: "an answer that cannot be read" });
    }
  }

  return {
    /** @param {string} path */
    get: (path) => request(path),
    /** For questions that Jira takes as a POST. They change nothing either. @param {string} path @param {unknown} body */
    ask: (path, body) => request(path, { body }),
  };
}

/** @typedef {ReturnType<typeof createJira>} Jira */
