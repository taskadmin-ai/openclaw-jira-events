import { sendDurableMessageBatch } from "openclaw/plugin-sdk/channel-outbound";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { runPluginCommandWithTimeout } from "openclaw/plugin-sdk/run-command";
import { createEventsService } from "openclaw-events-core";
import { createJira } from "./src/jira.js";
import { parseRules } from "./src/rules.js";
import { resolveSettings } from "./src/settings.js";
import { createJiraSource } from "./src/source.js";

const PLUGIN_ID = "jira-events";

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "Jira Events",
  description: "Polls Jira and starts one agent run per event.",
  register(api) {
    if (api.registrationMode !== "full") return;
    api.registerService(createEventsService({
      id: PLUGIN_ID, api,
      sdk: { sendDurableMessageBatch, runPluginCommandWithTimeout },
      resolve: resolveSettings,
      parse: (source, settings) => parseRules(source, settings.allowedProjects),
      createAdapter: ({ settings, signal }) => createJiraSource({
        jira: createJira({ ...settings, signal }), siteUrl: settings.siteUrl,
      }),
    }));
  },
});
