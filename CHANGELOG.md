# Changelog

## 0.1.2

- Moves to openclaw-events-core 0.2.0. Rules files, host settings and the saved state stay as they are.
- After a restart of the Gateway, a message in a ticket's thread that belongs to no run no longer makes a finished run count as cut off. The plugin itself writes such a message when a ticket left and came back during the run.

## 0.1.1

- A run that ends well just before a restart of the Gateway is no longer started a second time. A planned restart waits for running work and follows within a second of its end, before the plugin has looked again. The plugin now asks the run's session after the restart. The fix is in openclaw-events-core 0.1.1.

## 0.1.0

First version: `ticket_created`, `ticket_entered_status` and `ticket_matched`, with filters by status, type, label, component, assignee, parent, form, any other field, and JQL.
