# Working on this repository

An OpenClaw plugin that starts agent runs from Jira events. Read `README.md` for what it does and `SECURITY.md` for what it protects.

## Write for a stranger

Code, comments, tests, docs, branch names, commit messages, issues and pull requests: write all of it as public text. What belongs here is the plugin, its tests and docs, the technical reason for a change, public facts with a link where it helps, and made-up examples (`ACME-12`, `octocat`, `C0123456789`, `https://acme.atlassian.net`). Anything else does not. When in doubt, leave it out and ask a maintainer. Read the whole outgoing diff and the commit messages before every push. If something slipped through, stop and tell a maintainer, because a later commit does not remove it.

## Layout

| File | Holds |
|---|---|
| `index.js` | Wiring to OpenClaw. No decisions |
| `src/source.js` | What is read from Jira for each event, and what counts as new |
| `src/rules.js` | The settings of a rule, and the JQL it becomes |
| `src/jira.js` | Requests and rate limits. It only reads |
| `src/settings.js` | Host settings and defaults |

Everything that is not about Jira is in [openclaw-events-core](https://github.com/taskadmin-ai/openclaw-events-core): the rules file, threads, limits, retries, notices and the state file. Plain JavaScript with JSDoc types and no build step.

## Rules that must not break

1. The plugin never writes to Jira.
2. The agent's task holds the rule's instructions, plus links, IDs and numbers. Never a summary, name, status name or other text from Jira.
3. An empty answer is not proof of anything. Ask Jira to confirm the filter **after** the question that came back empty, before a ticket counts as gone, is dropped, or time moves on.
4. A rule cannot reach a project the host does not allow, whatever its JQL says.
5. When something cannot work, the channel is told. Silence is a bug.
6. No ticket text in the state file or the log.

## Things learned the hard way

- Jira's search answers 200 with an empty list for a project, status, type or component that does not exist, and for a token without access. Only `/rest/api/3/jql/parse?validation=strict` names the mistake. JQL with broken grammar is different: the search refuses it with a 400.
- That check accepts a status that exists anywhere on the site. Whether a project uses it is in `/rest/api/3/project/<key>/statuses`.
- A list that is cut off says nothing about what is behind the cut. Ask for the last changes first, so that new work is always in it, and call nothing old or new before a whole list was read.
- `at` of a candidate is when it began to wait, not when the ticket entered the status. The core takes work from before a run as seen by that run.
- The search index lags behind the database. `reconcileIssues` with ticket IDs, 50 at most, gives the current answer for those tickets. It can give a 404 when one of them was deleted.
- Statuses have the same name in many workflows. The ID can be the same in several projects, or different.
- `/rest/api/3/changelog/bulkfetch` gives `created` in milliseconds, the search gives text. Do not rely on the order of the changes.
- A history entry has a key called `toString`. Every object has a function by that name, so check with `Object.hasOwn`.
- Jira searches times by the minute only. A cut-off list that is asked for again can be the same list, for good.
- The field that holds a ticket's form has another number on every site. Look it up by its type, `com.atlassian.servicedesk:vp-origin`. JQL can search for a form only by name.
- Without an `Accept-Language` header, Jira picks a language for its messages by itself.

## Changing something

- Work on a branch and open a pull request.
- Add a test for every behavior you change. For a safeguard, also remove it once and see the test fail.
- A new rule setting also needs `schema/jira-events.schema.json`, `README.md` and `examples/jira.yml`. A new host setting needs `openclaw.plugin.json` and `README.md`. A test compares them with the code.
- Write docs and messages in short, plain sentences.
- The tests use a pretend Jira in `test/helpers.js`. When the real one behaves differently, change the pretend one first and see a test fail.

## Releasing

1. In a pull request, set the version with `npm version <x.y.z> --no-git-tag-version` and add its section to `CHANGELOG.md`.
2. After the merge, a maintainer tags that commit on `main`: `git tag -s v<x.y.z> -m v<x.y.z>`, then `git push origin v<x.y.z>`.
3. The release workflow runs the tests and publishes a GitHub Release with the package.

Never move or reuse a tag. A bad release is fixed by a new one.
