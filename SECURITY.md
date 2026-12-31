# Security

## Reporting a problem

Please do not open a public issue. Use **Report a vulnerability** on this repository's Security tab.

## What the plugin protects against

An agent that starts by itself reads text written by others. The plugin decides what may start it, and what it is told.

| Risk | What stops it |
|---|---|
| A rule reaches projects it should not | The host's `allowedProjects`. The query names the projects, a rule's own JQL cannot leave its brackets, and every ticket in the answer is checked again |
| Text in a ticket steers the agent's task | The task holds only the rule's instructions, the ticket's link and numbers. The link is built from a key that matches a strict pattern |
| A summary pings a whole channel or plants a link | It is reduced to one plain line before it is posted, and `show_summary: false` leaves it out |
| Lost access or a deleted status makes everything look new later | An empty answer is only believed after Jira has confirmed the filter, on every poll and before a waiting ticket is dropped |
| The plugin changes something in Jira | It has no function that does. It uses GET, and two questions that Jira takes as a POST |
| The token ends up somewhere else | It is sent to one address, and redirects are not followed |
| A half-finished edit of the rules takes effect | The file is used only when its content is what the last commit holds |
| Endless loops or cost | Limits per ticket, per rule and day, on tries, and on runs at once |
| Silence after a failure | The plugin announces every limit and failure itself |

## What it does not protect against

- **Who can start it.** Anyone who can bring a ticket into the state a rule looks for can start that rule. In a service project that includes customers. Do not let a rule do something that needs a person's approval only because a ticket exists.
- **The agent's own access.** Instructions are not a permission system. Give the agent's account only the access it needs.
- **Text the agent reads while it works.** Descriptions, comments and attachments are untrusted. The agent is told so, which helps but is not a guarantee.
- **The opening message in the thread.** A summary is made safe for display, but the agent can read its own thread.
- **People who can change the rules or the host config.** Both are trusted. That includes anyone who can commit in the checkout on the host.
