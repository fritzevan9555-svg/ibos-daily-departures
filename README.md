# iBOS Daily Departures

Use your signed-in iBOS session in Ego Browser to read **Jadwal Harian**, discover available admin sections, and prepare a dated trip in the iBOS Schedule form. This is an independent integration that runs on your computer.

## Install

Install and onboard [Ego Browser](https://lite.ego.app/), then open [iBOS](https://ibos.id) in Ego Browser and sign in manually. Use a profile for the iBOS account whose tools you want to use.

| App | Download | Installation |
| --- | --- | --- |
| Claude Desktop on macOS or Windows | [Claude extension (.mcpb)](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.2.0/ibos-daily-departures.mcpb) | Open the downloaded file, or choose **Settings > Desktop app > Manage Extensions > Advanced settings > Install Extension** and select it. Claude Desktop provides Node for the extension. [Claude installation guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) |
| Codex Desktop | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.2.0/ibos-daily-departures.zip) | Unzip, open **Open in Codex.html**, then click **Open in Codex** and review the install screen. Keep the extracted files together. [Codex local plugin links](https://learn.chatgpt.com/docs/app/commands#local-plugin) |
| Grok Build | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.2.0/ibos-daily-departures.zip) | Unzip. Under **Customize > Plugins > Import from Disk**, select the `ibos-daily-departures` folder inside `grok-build`. [Grok Build plugins](https://docs.grok.com/build/agents-window/plugins) |
| Google Antigravity App | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.2.0/ibos-daily-departures.zip) | Unzip and place the extracted folder in your project's `.agents/plugins/` directory. Open the project in Antigravity and check **Customizations > Installed**. [Antigravity local plugins](https://antigravity.google/docs/plugins/#manual-plugin-installation) |

The ZIP-based hosts need Node.js 24 or newer available on the host's PATH. Install Ego Browser and complete its onboarding on the same computer. Your host must permit local MCP processes. On macOS, if the app does not inherit your shell PATH, the plugin also tries Ego Browser's usual `~/.local/bin/ego-browser` location.

If Grok Build's import control is unavailable, place the folder from `grok-build` at `~/.cursor/plugins/local/ibos-daily-departures`, then restart or reload Grok Build. Local plugin imports must be allowed by your organization. [Grok Build plugin reference](https://docs.grok.com/build/agents-window/reference/plugins)

An eligible workspace administrator or developer can upload the ZIP through their workspace's plugin feature when their organization allows uploads and local MCP use. Check the workspace's plugin policies and available controls. [Workspace plugin controls](https://learn.chatgpt.com/docs/enterprise/apps-and-connectors), [OpenAI desktop-only plugins](https://developers.openai.com/plugins/deploy/desktop-only)

For Gemini CLI, the extracted ZIP is an optional local extension. Install it from a terminal using its extracted directory path, for example `gemini extensions install /path/to/ibos-daily-departures`. Antigravity App offers the graphical local-plugin route above. Gemini CLI's current GitHub release selector requires exactly one release asset for a generic archive, while this release contains both the ZIP and MCPB, so use the extracted-folder install for this release. [Gemini CLI extensions](https://geminicli.com/docs/extensions/), [Gemini CLI release selection](https://github.com/google-gemini/gemini-cli/blob/main/packages/cli/src/config/extensions/github.ts)

For an optional Codex CLI installation from the repository marketplace, run the following commands and restart Codex Desktop. The marketplace-dependent install is available after its catalog has been added and is visible.

```sh
codex plugin marketplace add fritzevan9555-svg/ibos-daily-departures
codex plugin add ibos-daily-departures@ibos-tools
```

## Verify and use

In a local chat with the installed tool enabled, ask:

> Use iBOS Daily Departures to verify my connection by reading today's daily departures report. Show the report date, departures, source, and totals.

The default date is today in `Asia/Jakarta`. Request another date in `YYYY-MM-DD` format. Times are shown in Western Indonesia Time (WIB). If your session expires, sign in again in Ego Browser and retry. If access still fails, verify your account can open **Jadwal Harian** and that the app allows local MCP and the Ego Browser executable.

For administration, ask what iBOS sections your account can open. To prepare a dated trip, give the route, crew row, date, and departure time. The tool fills the live **Admin > Schedule > Create** form and opens it for your review. Complete any operator-specific fields and press **Save** in iBOS. The tool checks the actual signed-in form and the options available to that account. Other operations use the normal iBOS screens through your agent's local browser controls where available.

The tool reads the report through your local signed-in browser session. Report data is returned to the host conversation and may be stored according to the host's settings. A local file is written only when you request one. Review your host's data practices before sharing a report.

## Schedule a report

After a successful report, ask Codex Desktop to create a recurring **local** automation. Choose your own schedule, timezone, and any approved local output directory. For example:

> Every day at 08:00 Asia/Jakarta, run locally in Codex Desktop using iBOS Daily Departures. Get today's WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

Review the schedule and local execution environment in Codex Desktop's Automations view. The machine needs to be awake and online, with Codex Desktop running and the same local plugin and signed-in Ego Browser profile available. For other apps, verify that their scheduler can reach the local MCP server before relying on it. Cloud jobs cannot assume access to your local signed-in account.

## Contribute

With Node.js 24 or newer and Python 3 on the developer machine, run:

```sh
npm ci
npm run build
npm test
npm run package
```

The build regenerates `plugins/ibos-daily-departures/dist/ibos.mjs` and `plugins/ibos-daily-departures/THIRD_PARTY_NOTICES.txt`. The package command writes the release assets to `release/`. The shipped bundle has its runtime dependencies included, and tests use synthetic data.

To run the bundled report command from a source checkout, use `node plugins/ibos-daily-departures/dist/ibos.mjs report` and optionally append a `YYYY-MM-DD` date. From an extracted plugin folder, use `node dist/ibos.mjs report`.
