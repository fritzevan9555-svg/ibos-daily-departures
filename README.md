# iBOS Daily Departures

Use your signed-in iBOS session in Ego Browser to read **Jadwal Harian**, prepare or save dated trips, search and update supported admin records, and operate visible iBOS controls in a browser workspace. The desktop plugin runs on your computer with your iBOS account’s existing privileges.

## Install

Install and onboard [Ego Browser](https://lite.ego.app/), then open [iBOS](https://ibos.id) in Ego Browser and sign in manually. Use a profile for the iBOS account whose tools you want to use.

| App | Download | Installation |
| --- | --- | --- |
| Claude Desktop on macOS or Windows | [Claude extension (.mcpb)](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.5.0/ibos-daily-departures.mcpb) | Open the downloaded file, or choose **Settings > Desktop app > Manage Extensions > Advanced settings > Install Extension** and select it. Claude Desktop provides Node for the extension. [Claude installation guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) |
| Codex Desktop | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.5.0/ibos-daily-departures.zip) | Unzip, open **Open in Codex.html**, then click **Open in Codex** and review the install screen. Keep the extracted files together. [Codex local plugin links](https://learn.chatgpt.com/docs/app/commands#local-plugin) |
| Grok Build | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.5.0/ibos-daily-departures.zip) | Unzip. Under **Customize > Plugins > Import from Disk**, select the `ibos-daily-departures` folder inside `grok-build`. [Grok Build plugins](https://docs.grok.com/build/agents-window/plugins) |
| Google Antigravity App | [Plugin ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.5.0/ibos-daily-departures.zip) | Unzip and place the extracted folder in your project's `.agents/plugins/` directory. Open the project in Antigravity and check **Customizations > Installed**. [Antigravity local plugins](https://antigravity.google/docs/plugins/#manual-plugin-installation) |

The ZIP-based hosts need Node.js 24 or newer available on the host's PATH. Install Ego Browser and complete its onboarding on the same computer. Your host must permit local MCP processes. On macOS, if the app does not inherit your shell PATH, the plugin also tries Ego Browser's usual `~/.local/bin/ego-browser` location.

If Grok Build's import control is unavailable, place the folder from `grok-build` at `~/.cursor/plugins/local/ibos-daily-departures`, then restart or reload Grok Build. Local plugin imports must be allowed by your organization. [Grok Build plugin reference](https://docs.grok.com/build/agents-window/reference/plugins)

An eligible workspace administrator or developer can upload the ZIP through their workspace's plugin feature when their organization allows uploads and local MCP use. Check the workspace's plugin policies and available controls. [Workspace plugin controls](https://learn.chatgpt.com/docs/enterprise/apps-and-connectors), [OpenAI desktop-only plugins](https://developers.openai.com/plugins/deploy/desktop-only)

For Gemini CLI, install the extracted plugin ZIP as a local extension by running `gemini extensions install /path/to/ibos-daily-departures` with the path to the extracted directory. [Gemini CLI extensions](https://geminicli.com/docs/extensions/)

For an optional Codex CLI installation from the repository marketplace, run the following commands and restart Codex Desktop. The marketplace-dependent install is available after its catalog has been added and is visible.

```sh
codex plugin marketplace add fritzevan9555-svg/ibos-daily-departures
codex plugin add ibos-daily-departures@ibos-tools
```

## Verify and use

In a local chat with the installed tool enabled, ask:

> Use iBOS Daily Departures to verify my connection by reading today's daily departures report. Show the report date, departures, source, and totals.

The default date is today in `Asia/Jakarta`. Request another date in `YYYY-MM-DD` format. Times are shown in Western Indonesia Time (WIB). If your session expires, sign in again in Ego Browser and retry. If access still fails, verify your account can open **Jadwal Harian** and that the app allows local MCP and the Ego Browser executable.

The tool reads the report through your local signed-in browser session. Report data is returned to the host conversation and may be stored according to the host's settings. A local file is written only when you request one. Review your host's data practices before sharing a report.

## Create a trip or manage admin records

In a local chat, you can ask:

> Create an iBOS trip for 2027-01-12 at 07:30 WIB on the Harbour Route with the Morning Crew and the description “Extra departure.” Show me the approval form before saving.

`save_ibos_trip` takes a `date` (YYYY-MM-DD), a departure `time` in WIB, the exact `route` and `crewRows` option labels, and an optional `description`. Each write requires your explicit approval in an MCP form presented in chat. Your host must support MCP form elicitation. Agreement in a regular chat message and model-supplied approval flags alone cannot authorize submission. If your host lacks form approval, `prepare_ibos_trip` opens a live draft in **Admin > Schedule > Create**. Review the draft, complete any remaining fields, and press **Save** in iBOS.

Ask `list_ibos_admin_sections` which sections your account can open. Use `browse_ibos_admin` with a section and optional page to view standard admin records, and `inspect_ibos_form` to see the visible create, edit, or delete form and available field choices. `apply_ibos_admin_action` can submit a standard create, edit, or single-record delete after approval for that operation, subject to your actual iBOS privileges. The signed-in account, role, and form must stay the same through submission. Use the browser workspace described below for other visible iBOS controls. If a network failure leaves the outcome uncertain, check iBOS before retrying.

Use `search_ibos_admin` with a discovered section and a query to scan a bounded number of standard list pages that your account can read. The scan searches visible records. If the result includes a continuation, use its `startPage` and `startOffset` with the same section and query to resume the scan.

Use `apply_ibos_bulk_actions` to group up to 12 supported create, edit, and delete operations for the same signed-in account. Provide the actions in order and describe the batch's purpose as its `intent`. Review the target and proposed changes for every item in a single MCP approval form. After you approve the full batch, the tool reports each item as `success`, `rejected`, `unknown`, or `not_started`. Execution stops if it cannot determine an item's outcome. Check iBOS before retrying, since earlier operations may already have succeeded.

## Use the browser workspace

For a custom feature available to your signed-in account, ask in a local chat:

> Use my signed-in iBOS workspace to inspect the custom feature I describe. Show me the proposed steps for approval, carry out the approved steps, and compare the resulting screen with the change I requested.

`open_ibos_workspace` opens the workspace, and `inspect_ibos_workspace` reads the visible iBOS screen and controls. `operate_ibos_workspace` can click, fill, choose or select, check, press a keyboard key, and accept or dismiss a supported native dialog. Actions performed through chat require your approval in the host's native MCP approval form. Review each proposed action before approving it. The workspace keeps the same browser session and account across calls, and visible same-origin iBOS controls remain subject to the account's actual iBOS permissions. Tool results describe the interaction, so inspect the resulting screen and check for iBOS confirmation to verify that a change was saved.

`operate_ibos_workspace` also supports two file operations. In each case, give the tool the visible control ID and the exact path as its `value`, then approve that one action.

- `upload` attaches one file to a visible file input. Provide the absolute local path of the exact source file. Review the path, size, and SHA-256 in the approval form. Attaching may trigger an immediate upload. If the form needs a separate submit, that action requires its own approval.
- `export` triggers one supported download. Provide the absolute path of an existing local destination directory and approve it before the download. The tool reports the resulting local file path.

Use `handoff_ibos_workspace` to take over in Ego Browser for MFA, CAPTCHAs, and unsupported controls. Use `close_ibos_workspace` when finished. Keep credentials in the browser. The workspace does not use external tabs or accept arbitrary agent-supplied JavaScript, URLs, or console commands. Coverage depends on the visible interface and supported controls.

For regular trips and standard admin forms, continue using the optimized trip and admin actions above. Use the scheduled report workflow below for recurring reports.

## Schedule a report

After a successful report, ask Codex Desktop to create a recurring **local** automation. Choose your own schedule, timezone, and any approved local output directory. For example:

> Every day at 08:00 Asia/Jakarta, run locally in Codex Desktop using iBOS Daily Departures. Get today's WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

Review the schedule and local execution environment in Codex Desktop's Automations view. The machine needs to be awake and online, with Codex Desktop running and the same local plugin and signed-in Ego Browser profile available. For other apps, verify that their scheduler can reach the local MCP server before relying on it. Cloud jobs cannot assume access to your local signed-in account.

### Run on GitHub Actions

Install the starter in a new private GitHub repository created from scratch. It signs in through the standard first-party iBOS form using the GitHub Actions repository secrets `IBOS_USERNAME` and `IBOS_PASSWORD`. The run uploads the Markdown report as a private artifact available to people with access to the repository. [Download the cloud starter ZIP](https://github.com/fritzevan9555-svg/ibos-daily-departures/releases/download/v0.5.0/ibos-cloud-report.zip)

The template runs daily at 00:17 UTC (07:17 WIB). Edit its UTC cron to reschedule, or run it manually from the Actions tab. Accounts that require interactive MFA have no authorized cloud workflow yet. [Cloud template README](https://github.com/fritzevan9555-svg/ibos-daily-departures/blob/v0.5.0/cloud-report/README.md)

## Contribute

With Node.js 24 or newer and Python 3 on the developer machine, run:

```sh
npm ci
npm run build
npm test
npm run package
```

The build regenerates `plugins/ibos-daily-departures/dist/ibos.mjs` and `plugins/ibos-daily-departures/THIRD_PARTY_NOTICES.txt`. The package command writes the plugin ZIP, MCPB, and cloud starter ZIP to `release/`. The shipped bundle includes its runtime dependencies, and tests use synthetic data.

To run the bundled report command from a source checkout, use `node plugins/ibos-daily-departures/dist/ibos.mjs report` and optionally append a `YYYY-MM-DD` date. From an extracted plugin folder, use `node dist/ibos.mjs report`.
