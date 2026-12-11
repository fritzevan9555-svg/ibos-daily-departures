---
name: ibos-daily-report
description: Use when someone wants to connect their iBOS account, prepare or save trips, work with supported iBOS admin records or a signed-in iBOS browser workspace, read Jadwal Harian, or schedule daily reports.
---

# iBOS daily departures

Use `list_live_departures` for the user's daily iBOS departures, passenger counts, and capacity. The optional report date is a real calendar date in `YYYY-MM-DD` format and defaults to today in `Asia/Jakarta`. Show the date, departure times in Western Indonesia Time (WIB), routes, displayed passenger counts and capacity, totals, and the source report link. Present capacity and passenger count as shown on the report.

## Connect the account

1. Use a local host with the plugin installed and local MCP enabled. Install and onboard Ego Browser on the same computer. ZIP-based hosts need Node.js 24 or newer on the host's PATH. On macOS, the tool can find Ego Browser in `~/.local/bin/ego-browser` after a PATH lookup fails. [Ego Browser download](https://lite.ego.app/download)
2. Have the user open [iBOS](https://ibos.id) in Ego Browser, sign in manually, and check they can open **Jadwal Harian**. Keep credentials and session material in the browser. Switching iBOS accounts means switching the signed-in browser session.
3. On request, verify the connection with a live report in the current local chat. If sign-in expired, the origin differs, or the report layout cannot be verified, report the failure and have the user sign in again and confirm report access in Ego Browser. Use the fixed iBOS report source through the plugin. Keep business data in the report response or a local file the user requests.

## iBOS administration

For a single dated departure, collect `date` in YYYY-MM-DD format, `time` in WIB, the exact `route` and `crewRows` option labels, and any optional `description`. Use `save_ibos_trip` when the user asks to save the trip and the host supports MCP form elicitation. For a draft or when the host lacks form approval, use `prepare_ibos_trip` to open the live draft. Ask the user to review it, complete any remaining fields, and press **Save** in iBOS.

Use `list_ibos_admin_sections` to discover visible sections. Use `browse_ibos_admin` with a section and optional page to find visible standard admin records. Use `inspect_ibos_form` to read the visible create, edit, or delete form and its field choices. Resolve any ambiguity about the target or proposed changes before calling `apply_ibos_admin_action`. This tool supports standard create, edit, and single-record delete operations within the signed-in account's actual privileges. The signed-in account, role, and form must stay the same through submission. For other visible iBOS controls, use the browser workspace described below.

For search, call `search_ibos_admin` with a discovered section and a query. It scans a bounded number of standard list pages visible to the signed-in account. When the tool returns a continuation, reuse its `startPage` and `startOffset` with the same section and query.

For a batch of supported create, edit, or delete operations, use `apply_ibos_bulk_actions` within the same signed-in account. Present the complete preview of every item in one host-provided MCP approval form. Report each returned outcome as `success`, `rejected`, `unknown`, or `not_started`. If any item has an ambiguous outcome, stop and check iBOS before retrying. Earlier items may already have completed.

Single writes each require approval in a host-provided MCP form in chat. Regular chat agreement and model-supplied approval flags alone cannot submit a change. Stop the operation if the user declines approval. Report success only after iBOS confirms the change or the user confirms a manual submission. If a network failure leaves the outcome uncertain, check iBOS before retrying.

## Signed-in iBOS workspace

Use `open_ibos_workspace` and `inspect_ibos_workspace` to inspect the visible iBOS screen and controls in the user's signed-in session. The workspace keeps the same browser session and account across calls. Visible same-origin iBOS controls remain subject to the account's actual iBOS permissions.

Use `operate_ibos_workspace` to click, fill, choose or select, check, press a keyboard key, or accept or dismiss a supported native dialog. Resolve ambiguity about the target and proposed action before proceeding. Each action through chat requires approval in the host's native MCP approval form. Stop if the user declines. Tool results describe the interaction. Inspect the resulting screen and look for iBOS confirmation before reporting that a change was saved. If the outcome is uncertain, check iBOS before retrying.

Use the `upload` operation in `operate_ibos_workspace` to attach one exact local file to a visible file input. Use the explicit absolute file path the user provided as `value`. Ask the user to review the file path, size, and SHA-256 shown in the MCP approval. Attachment may start an upload immediately. Request separate approval for any subsequent submit action.

Use the `export` operation in `operate_ibos_workspace` to download one file from a visible, supported control. Use the absolute path of the existing local destination directory the user specified as `value`. After the approved action completes, report the resulting local file path.

Use `handoff_ibos_workspace` for the user to handle MFA, CAPTCHAs, and unsupported custom inputs in Ego Browser. Use `close_ibos_workspace` when finished. Keep credentials in the browser. Do not use external tabs, raw credentials, or broad agent-supplied JavaScript, URLs, or console commands. Workspace coverage depends on the visible interface and supported controls.

Example request:

> Use my signed-in iBOS workspace to inspect the custom feature I describe. Show me the proposed steps for approval, carry out the approved steps, and compare the resulting screen with the change I requested.

Continue using the optimized trip and standard admin form actions for normal workflows and the scheduled report workflow for recurring reports.

## Schedule only when requested

Verify a live read with `list_live_departures` in the current chat before creating a schedule. Use the desktop scheduler for local execution. Use the run time and timezone the user gave, asking for either value only if it is missing. Use the user's local workspace and save a file only to a user-approved destination. Report the chosen schedule and destination after creating it. Resolve the bundled `dist/ibos.mjs` from the installed plugin directory and include its absolute path in the schedule when local shell access is available. That lets the local run call `node <absolute bundled path> report` if the MCP tool is unavailable in its context. Verify the file exists before including the path.

In apps other than Codex Desktop, verify that the scheduler can reach the local MCP server before scheduling a report. A cloud job cannot assume access to the signed-in local browser session.

Example request:

> Every day at 08:00 Asia/Jakarta, run locally in Codex desktop using iBOS Daily Departures. Get today’s WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

The scheduled run uses the same installed plugin and signed-in Ego Browser profile. It needs Codex desktop running and the user's machine awake and online. If the schedule cannot access the local plugin, ask the user to verify the local run environment in the desktop Automations view and that iBOS Daily Departures is enabled in the desktop plugin settings. Offer the report on demand in the local chat.

If the user asks for GitHub Actions, use the `ibos-cloud-report.zip` starter in a new private repository. The user sets `IBOS_USERNAME` and `IBOS_PASSWORD` directly as GitHub Actions repository secrets for standard first-party iBOS sign-in. The template runs daily at 00:17 UTC (07:17 WIB) by default, supports a custom UTC cron and a manual run, and saves the Markdown report as a private run artifact. Accounts that require interactive MFA have no authorized cloud workflow yet. [Cloud template README](https://github.com/fritzevan9555-svg/ibos-daily-departures/blob/v0.5.0/cloud-report/README.md)
