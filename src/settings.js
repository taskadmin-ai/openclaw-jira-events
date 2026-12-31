// Host settings: how to reach Jira, and how far rules may go.

import { commonSettings, settingsReader } from "openclaw-events-core";

const SITE = /^https:\/\/[a-z0-9](?:[a-z0-9.-]{0,250}[a-z0-9])?$/;
const CLOUD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s:@]{1,100}@[^\s:@]{1,150}$/;
export const PROJECT = /^[A-Z][A-Z0-9_]{1,49}$/;

/** @param {any} raw @param {Record<string, string | undefined>} env */
export function resolveSettings(raw = {}, env = {}) {
  const read = settingsReader(raw, env);
  const { problems } = read;
  const common = commonSettings(read, raw, { pollSeconds: 10, minPollSeconds: 5 });
  /** @param {string} name @param {string | undefined} value @param {RegExp} pattern @param {string} what */
  const matching = (name, value, pattern, what) => {
    if (value === undefined || pattern.test(value)) return value;
    problems.push(`${name} must be ${what}`);
    return undefined;
  };
  const site = read.givenOrEnv("siteUrl", "ATLASSIAN_SITE_URL")?.replace(/\/+$/, "").toLowerCase();
  const siteUrl = matching("siteUrl", site, SITE, "the address of the Jira site, such as https://acme.atlassian.net");
  // They stand for two ways to sign in. One that is written in the config settles it, whatever
  // the environment holds for another tool.
  const own = { email: raw.email !== undefined, cloudId: raw.cloudId !== undefined };
  const email = own.cloudId && !own.email ? undefined : matching("email", read.givenOrEnv("email", "ATLASSIAN_EMAIL"), EMAIL, "the email address of the token's account");
  const cloudId = own.email && !own.cloudId ? undefined : matching("cloudId", read.givenOrEnv("cloudId", "ATLASSIAN_CLOUD_ID"), CLOUD_ID, "the ID of the Atlassian site, 32 hexadecimal digits with hyphens");
  const jiraToken = read.givenOrEnv("jiraToken", "ATLASSIAN_API_TOKEN", "JIRA_API_TOKEN");
  const allowedProjects = [...new Set(read.list("allowedProjects", PROJECT, 'project keys, such as "ACME"'))];
  const settings = {
    ...common, siteUrl: siteUrl ?? "", email, cloudId, jiraToken: jiraToken ?? "", allowedProjects,
    maxRounds: read.int("maxRoundsPerTicket", 5, 1),
  };
  if (problems.length === 0) {
    if (!siteUrl) problems.push("siteUrl is missing. It is the address of the Jira site, such as https://acme.atlassian.net");
    if (!jiraToken) problems.push("no Jira token. Provide ATLASSIAN_API_TOKEN in the Gateway environment");
    if (email && cloudId) problems.push("there is both an email and a cloudId. Set the one that belongs to the token in the config: cloudId for a service account, email for a personal account");
    if (!email && !cloudId) problems.push("cloudId is missing. A token of a personal account needs email instead");
    if (allowedProjects.length === 0) problems.push("allowedProjects is missing, so no rule can be used");
  }
  return settings;
}

/** @typedef {ReturnType<typeof resolveSettings>} Settings */
