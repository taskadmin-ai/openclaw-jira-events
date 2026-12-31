# Jira Events for OpenClaw

Starts an [OpenClaw](https://github.com/openclaw/openclaw) agent when something happens in Jira, without anyone asking.

| Event | Starts when |
|---|---|
| `ticket_created` | a new ticket matches the rule |
| `ticket_entered_status` | a ticket moves into a status you name, for example "Ready for QA" |
| `ticket_matched` | a ticket starts to match the rule, for example because it got a label or was assigned to the agent |

You write short rules in a YAML file: which event, which tickets, and what the agent should do. The plugin polls Jira Cloud, so Jira needs no webhook, app or automation, and the Gateway needs no public address. No model runs until there is work.

For every ticket the plugin posts a tagged message in your channel, then the agent does its reporting in that message's thread:

> 📥 **[qa-ready]** ACME-288: Add a planning option
>
> 🆕 **[help-desk-intake]** DESK-1042
>
> 🎯 **[assigned-to-me]** ACME-301: Export fails for large files
>
> ⏸️ **[qa-ready]** Paused on ACME-240

Slack and Discord are supported. The plugin itself only reads Jira. It has no function that changes a ticket.

The [announcement](https://www.taskadmin.ai/blog/jira-events-for-openclaw) walks through complete rules, and the [overview](https://www.taskadmin.ai/software/jira-events) sums the plugin up on one page.

## Two files, two owners

**The rules file** says what starts the agent and what it does. It belongs to the team, in a Git repository where changes are reviewed.

**The host config** (`openclaw.json`) says how far rules can go: which projects, which model, how much at once. It belongs to the operator. A rule cannot go past it.

## Rules

A complete example is in [`examples/jira.yml`](examples/jira.yml).

```yaml
version: 1
report_to: slack:channel:C0123456789 # #agent-events

rules:
  - name: qa-ready
    event: ticket_entered_status
    projects: [ACME]
    statuses: [10001] # Ready for QA
    labels: [agent-qa]
    instructions: |
      Comment "👀 Testing this now" on the ticket. Test every acceptance
      criterion, then edit that comment into the result.
      Never move the ticket.
```

Every rule has these:

| Setting | Meaning |
|---|---|
| `name` | Lower case letters, digits and hyphens. Shown in every message, so people can search for it. |
| `event` | One of the three events above. |
| `projects` | Project keys. |
| `instructions` | What the agent should do, in plain language. Name a skill if you have one. |

These choose the tickets. Use any of them with any event. **A list means any of its entries. Settings are combined, so a ticket has to pass all of them.**

| Setting | Meaning |
|---|---|
| `statuses` | IDs (`10001`) or names (`"Ready for QA"`). An ID survives when someone renames the status. Needed for `ticket_entered_status`. |
| `types` | Issue types, such as `Bug`. |
| `labels` | Labels. |
| `components` | Components. Every project has its own list, and some have none. |
| `assignees` | `me` for the agent's own account, `none`, or account IDs. |
| `parents` | Epics or other parents, by key. |
| `request_types` | Forms of Jira Service Management, by number. |
| `fields` | Any other field, custom ones too. See below. |
| `jql` | Anything else, in Jira's own query language and without `ORDER BY`. |

**Other fields.** `fields` takes the name of a field as you see it in Jira, and the values that count:

```yaml
fields:
  Team: [Mobile, Web]          # Mobile or Web
  Severity: [High]             # and High
  customfield_10050: [Beta]    # by ID, when two fields have the same name
```

This works for fields with something to choose from or a number: dropdowns, checkboxes, people, dates, `Priority`, `Sprint`. It does not work for free text. A field or option that does not exist is announced in the channel, with the name Jira could not find. The exception is people: write an account ID, because Jira does not report a wrong one.

**People.** Three ways to pick tickets by who is on them:

```yaml
# assigned to the agent. `me` is its own account, `none` is nobody
assignees: [me]
```

```yaml
# assigned to one of two people
assignees: ["712020:0a1b2c3d-0000-4000-8000-000000000001", "712020:0a1b2c3d-0000-4000-8000-000000000002"]
```

```yaml
# another field that holds a person, such as Reporter or a custom field called Developer
fields:
  Developer: ["712020:0a1b2c3d-0000-4000-8000-000000000001"]
```

Settings are combined, so `assignees` next to `Developer` means both. For any of them, and for the agent's own account in such a field, use `jql`:

```yaml
jql: assignee = currentUser() OR Developer = currentUser()
```

- **Finding an account ID:** open the person's profile in Jira. The ID is the last part of the address, after `/people/`.
- **Check it on one ticket.** Jira does not say when an account ID is wrong. The rule then never matches.
- **Be careful with Reporter and the agent's own account.** An agent that files tickets would start itself.

And these are optional:

| Setting | Meaning |
|---|---|
| `show_summary` | `false` keeps the ticket's summary out of the channel. The plugin then does not even read it. |
| `icon` | One emoji or a shortcode in quotes, `":rocket:"`. Each event has a default. ⏸️ is reserved. |
| `report_to` | Another channel for this rule. `slack:channel:<id>` or `discord:channel:<id>`. |

Some filters that need `jql`:

```yaml
jql: labels = agent AND labels = mobile                       # both labels
jql: labels is EMPTY OR labels != no-agent                    # everything except this label
jql: priority in (High, Highest) AND sprint in openSprints()  # urgent, in the current sprint
jql: Team is EMPTY                                            # a field that nobody has filled in
jql: due <= 2d AND statusCategory != Done                     # due soon and still open
```

See [Writing a good filter](#writing-a-good-filter) for what to avoid.

**Finding the numbers.** The ID of a status is in the address of its page under *Settings, Work items, Statuses*, and in the answer to `/rest/api/3/project/<KEY>/statuses`. The number of a form is in the address of its page in the customer portal: `/portal/1/group/2/create/25` is form `25`.

**Swimlanes.** A board column stands for one or more statuses, so use those. A swimlane is a view on a filter, so use what the lane is made of: a label, an assignee, an epic or its JQL.

Every setting is checked, and an unknown one is refused, so a typo cannot go unnoticed. A refused rule is announced in the channel at the top of the file.

Check a file before merging it. The names after the file are the projects the host allows:

    node bin/check-rules.js path/to/jira.yml ACME DESK

There is also a [JSON schema](schema/jira-events.schema.json) for editors. The checker is the same code the plugin runs, so it has the last word. Neither asks Jira.

### Mistakes that Jira keeps quiet about

Jira's search does not say when a project, status or component does not exist. It answers with an empty list, just like when there are no such tickets. A token that lost its access looks the same. So the plugin has every filter confirmed by Jira on each poll, and says in the channel what is wrong with it. When it is repaired in Jira, the rule goes on by itself within about five minutes.

Two things nobody can check for you: a label that no one uses yet, and a condition that is valid but never true.

### When a change takes effect

The plugin reads the file every few seconds. New instructions apply to new work right away. When a rule's filter changes, the rule starts afresh: whatever matches at that moment is left alone. A rule that is refused, for example because of a typo, keeps its place. Once it is repaired it goes on where it was, and tickets that came in between are picked up.

By default the file is used only when its content is exactly what the last commit in its checkout holds. If it cannot be used, the last good version stays active, also after a restart, and the channel is told. That check catches a half-finished edit. It does not prove that a change was reviewed.

### What each event does exactly

**`ticket_created`** Tickets that were created before the rule went live are left alone. Fields that are filled in during the first ten minutes still count, for example a label that an automation adds. Tickets that arrive while the Gateway is down, or while a limit holds the rule back, are picked up later, oldest first.

**`ticket_entered_status`** Tickets that are in the status when the rule goes live are left alone. A ticket that leaves and comes back is a new round in the same thread, also when that happens between two polls. Moving between two statuses of the same rule is no new entry. A ticket that qualifies later, while it is in the status, starts at that moment, unless more tickets match than the rule can look at (see [Known limits](#known-limits)).

**`ticket_matched`** Tickets that match when the rule goes live are left alone. A ticket that stops matching and then matches again is a new round.

Just before a run starts, the plugin asks Jira once more whether the ticket still matches, past the search index. A ticket that someone else has taken care of in the meantime is skipped.

## One ticket, one run

A ticket can stay in a status, or keep matching a filter, for as long as it likes. The rule starts once. The agent does not have to move the ticket or take off a label, and comments, edits and restarts of the Gateway change nothing.

### Running again

| To get another run | How long to wait |
|---|---|
| Move the ticket out of the status and back (`ticket_entered_status`) | Not at all. Jira's history shows the move, even between two polls |
| Take a label off and put it back, or change whatever else the filter looks at | Half a minute in between. There is no history to go by, so the plugin has to look while the ticket is out |
| Ask in the ticket's thread | Not at all. This reaches the session that did the work, and it does not count as a round |

A new run starts within seconds, in the same thread.

**One rule never has two runs at once on a ticket.** While the agent is on it:

- Moving the ticket out and back within five minutes changes nothing, however often. The plugin says so in the thread, once. If you do want another run, do it again when the agent is done.
- A ticket that was out for longer may have been worked on. It gets one more run when the current one has ended, also when it is moved to and fro after that.

Moves that happen before the run has started all belong to that one run. The times above are for the default `pollSeconds`.

A `ticket_created` rule runs once for each ticket and never again.

A run that crashes is tried again by itself. So is one that a restart of the Gateway cut off: OpenClaw does not take it up again, so the plugin does, and tells the agent to look at what is already done. A run that ends normally counts as done, also when the result is poor: the plugin does not judge it.

Two rules that match the same ticket each start a run. They do not know about each other, and with `maxInFlight` above 1 both can run at the same time.

### Showing on the ticket that work is going on

The plugin only reads Jira, so the ticket itself does not show that a run has started. The agent can say so. Tell it in the instructions to comment first and to edit that comment into the result, as the `qa-ready` rule in the [example file](examples/jira.yml) does. Its account needs to be allowed to comment and to edit its own comments.

When a run fails for good, the first comment stays as it is. The channel says that the run failed.

### Writing a good filter

**Be careful with time.** A ticket can drift in and out of a filter like this one without anyone touching the status, and every return is a new round:

```yaml
jql: updated >= -1d   # avoid: every comment brings the ticket back, also the agent's own
```

A condition that becomes true once and stays true is fine:

```yaml
jql: due <= 2d        # fine: starts once, two days before the date
jql: created <= -14d  # fine: starts once, when the ticket is two weeks old
```

**Mind what the agent changes.** When its work makes the ticket leave the filter and something brings it back, that is a new round. `maxRoundsPerTicket` ends such a loop.

**Do not search in text.** With `comment ~ "rerun"` or `summary ~ "urgent"`, everyone who can write in the ticket can start the agent. Use something that only your team can set, such as a status or a label.

**`jql` cannot widen a rule.** It is added to the other settings, so it can only leave tickets out. A rule stays within its own projects and the host's `allowedProjects`, whatever its JQL says. When one of the other settings can do the job, prefer it: it is easier to review.

**Try it in Jira first.** Paste the JQL into Jira's own search. What it lists is what the rule sees, as long as the agent's account has the same access as yours.

## Limits, and how you hear about them

| Limit | Default | Host setting |
|---|---|---|
| Runs per ticket and rule | 5 | `maxRoundsPerTicket` |
| Tries when a run fails | 3 | `maxAttempts` |
| Runs per rule and UTC day | 100 | `maxRunsPerRulePerDay` |
| Runs at once | 1 | `maxInFlight` |

The daily limit is high on purpose. It is there to stop a runaway, such as a filter that matches far more than you meant, and not normal work. Set it lower for a rule set that should stay small. Work over it stays in line for the next day. When several rules have work, the one with the fewest runs that day goes first.

**When the plugin stops or skips work, it says so.** The message comes from the plugin's own code, not from a model, so it appears even when the agent is the problem. Each is posted once. If a message cannot be delivered, the plugin keeps trying and reports a failed service in `openclaw health`.

### How fast it is

The plugin looks every ten seconds, so work starts about 5 to 20 seconds after the ticket has moved. Jira needs a moment of its own before a change shows up in its search.

Jira allows a paid site [100 calls a second](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/) for each kind of call, and a free one 25. Everything that uses the site shares that. Each look is one search and one check of the filter for each rule, so 50 rules, over all agents together, use about 5 percent on a paid site and 20 percent on a free one. The hourly quota that Jira has for apps does not count for API tokens. When Jira asks for a pause, nothing is sent until it is over. Set `pollSeconds` higher if you want to use less.

## Safety

- **Anyone who can create or change a ticket can start the agent**, within your rules. In a service project that can be every customer with access to the portal. Use `request_types`, or a label that only your team can set.
- **Nothing that was typed into a ticket is put in the agent's task.** It holds your instructions, the ticket's link and some numbers. The agent is told to treat what it reads in Jira as untrusted.
- **A trigger is not a permission.** Instructions such as "never move the ticket" are not a technical block. The agent has whatever Jira access its account has.
- **Summaries are shown in your channel.** For sensitive projects set `show_summary: false`.

More in [SECURITY.md](SECURITY.md).

## Install

Needs OpenClaw 2026.12.18 or later, Jira Cloud, and a Slack or Discord channel the agent can post in.

    openclaw plugins install git:github.com/taskadmin-ai/openclaw-jira-events@v0.1.2 --no-enable --accept-capabilities

Always name a version. The plugin runs next to your agent's credentials, so an update should be a decision and not a surprise.

Give the agent its own Atlassian account. The plugin takes two kinds of API token:

| Account | Environment of the Gateway |
|---|---|
| Service account | `ATLASSIAN_API_TOKEN` and `ATLASSIAN_CLOUD_ID` |
| Personal account, with a token without scopes | `ATLASSIAN_API_TOKEN` and `ATLASSIAN_EMAIL` |

The cloud ID is shown at `https://<your site>/_edge/tenant_info`. The token of a service account needs the scope `read:jira-work`, and for checking the numbers of forms also `read:servicedesk-request`. Without the second one, forms still work, but a wrong number is not announced.

Then add the host config. If you use `plugins.allow`, add `jira-events` to it. The change makes the Gateway reconnect its chat channels, so pick a quiet moment.

```json5
plugins: {
  entries: {
    "jira-events": {
      enabled: true,
      config: {
        rulesFile: "/path/to/checkout/events/jira.yml",
        siteUrl: "https://acme.atlassian.net",
        allowedProjects: ["ACME", "DESK"],
      },
    },
  },
}
```

The Gateway log shows `jira-events: loaded 3 rules, refused 0`.

### Host settings

| Setting | Default | Meaning |
|---|---|---|
| `rulesFile` | required | Absolute path of the rules file. |
| `allowedProjects` | required | Project keys that rules may use. |
| `siteUrl` | `ATLASSIAN_SITE_URL` | Address of the Jira site. After a change, remove the state file: its links belong to the old address, and the plugin stops when they do not fit. All rules then start afresh. |
| `cloudId` | `ATLASSIAN_CLOUD_ID` | For the token of a service account. |
| `email` | `ATLASSIAN_EMAIL` | For the token of a personal account. Set this or `cloudId`, not both. One in the config wins over the environment. |
| `jiraToken` | `ATLASSIAN_API_TOKEN`, then `JIRA_API_TOKEN` | Leave it out to use the environment. |
| `requireCommittedRules` | `true` | Use the rules file only when it is committed. |
| `agentId` | `main` | The agent that does the work. |
| `model` | the agent's own | An alias or `provider/model`. Also needs `subagent: { allowModelOverride: true }` beside `config`. |
| `pollSeconds` | 10 | How often to look, at least 5. |
| `jobTimeoutSeconds` | 3600 | When a run that no longer answers counts as failed. One that still works gets three times as long. |

The limits above are host settings too. A setting that is given but cannot be used is never replaced by its default without a word. The plugin then does not start, and `openclaw health` says which setting it is.

## Known limits

- Jira Cloud only.
- For `ticket_entered_status` and `ticket_matched`, a rule looks at up to 1000 matching tickets, the ones that changed last. The channel is told when there are more. A `ticket_matched` rule with more than that at the beginning starts nothing until there are fewer, because it cannot tell old matches from new ones. A `ticket_entered_status` rule still starts for tickets that enter the status, but not for ones that were in it before and only qualify now.
- For `ticket_created`, up to 10,000 new tickets are read in one poll. The channel is told when an import brings more.
- A ticket that enters a status and leaves it again between two polls is not seen.
- The plugin cannot end a run. One that passes its time limit counts as failed and is tried again in the same session.
- Whether a ticket is new is judged by the clock of the host. When that runs ahead, tickets from the first moments of a new rule are left alone.
- A ticket that moves to another project keeps its history with the rule only when that project is in the rule too.
- State is kept in `<state dir>/jira-events/state.json`. It holds ticket keys, links and times, and no text from tickets. A ticket is forgotten 30 days after its last run or after the rule last matched it, whichever is later.

## Development

The parts that are not about Jira live in [openclaw-events-core](https://github.com/taskadmin-ai/openclaw-events-core). Use the Node version in `.nvmrc`.

    npm ci
    npm test
    npm run check-example

Type checking needs the OpenClaw SDK types. `.github/workflows/ci.yml` shows how to get them.

## License

[MIT](LICENSE)
