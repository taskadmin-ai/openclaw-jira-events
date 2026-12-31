# Changelog

## 0.1.1

- A run that ends well just before a restart of the Gateway is no longer started a second time. A planned restart waits for running work and follows within a second of its end, before the plugin has looked again. The plugin now asks the run's session after the restart. The fix is in openclaw-events-core 0.1.1.

## 0.1.0

First version: `ticket_created`, `ticket_entered_status` and `ticket_matched`, with filters by status, type, label, component, assignee, parent, form, any other field, and JQL.
