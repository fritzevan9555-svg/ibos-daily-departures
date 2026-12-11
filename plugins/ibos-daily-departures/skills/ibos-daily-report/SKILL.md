---
name: ibos-daily-report
description: Use when someone wants to connect their iBOS account, prepare or save trips, work with supported iBOS admin records, read Jadwal Harian, or schedule daily reports.
---

# iBOS daily departures

Use `list_live_departures` for the user's daily iBOS departures, passenger counts, and capacity. The optional report date is a real calendar date in `YYYY-MM-DD` format and defaults to today in `Asia/Jakarta`. Show the date, departure times in Western Indonesia Time (WIB), routes, displayed passenger counts and capacity, totals, and the source report link. Present capacity and passenger count as shown on the report.

## Connect the account

1. Use a local host with the plugin installed and local MCP enabled. Install and onboard Ego Browser on the same computer. ZIP-based hosts need Node.js 24 or newer on the host's PATH. On macOS, the tool can find Ego Browser in `~/.local/bin/ego-browser` after a PATH lookup fails. [Ego Browser download](https://lite.ego.app/download)
2. Have the user open [iBOS](https://ibos.id) in Ego Browser, sign in manually, and check they can open **Jadwal Harian**. Keep credentials and session material in the browser. Switching iBOS accounts means switching the signed-in browser session.
3. On request, verify the connection with a live report in the current local chat. If sign-in expired, the origin differs, or the report layout cannot be verified, report the failure and have the user sign in again and confirm report access in Ego Browser. Use the fixed iBOS report source through the plugin. Keep business data in the report response or a local file the user requests.

## iBOS administration

For a single dated departure, collect `date` in YYYY-MM-DD format, `time` in WIB, the exact `route` and `crewRows` option labels, and any optional `description`. Use `save_ibos_trip` when the user asks to save the trip and the host supports MCP form elicitation. For a draft or when the host lacks form approval, use `prepare_ibos_trip` to open the live draft. Ask the user to review it, complete any remaining fields, and press **Save** in iBOS.

Use `list_ibos_admin_sections` to discover visible sections. Use `browse_ibos_admin` with a section and optional page to find visible standard admin records. Use `inspect_ibos_form` to read the visible create, edit, or delete form and its field choices. Resolve any ambiguity about the target or proposed changes before calling `apply_ibos_admin_action`. This tool supports standard create, edit, and single-record delete operations within the signed-in account's actual privileges. The signed-in account, role, and form must stay the same through submission. For unsupported custom interfaces, direct the user to the normal iBOS screen.

Each write requires approval for that specific operation in a host-provided MCP form in chat. Regular chat agreement and model-supplied approval flags alone cannot submit a change. Stop the operation if the user declines approval. Report success only after iBOS confirms the change or the user confirms a manual submission. If a network failure leaves the outcome uncertain, check iBOS before retrying.

## Schedule only when requested

Verify a live read with `list_live_departures` in the current chat before creating a schedule. Use the desktop scheduler for local execution. Use the run time and timezone the user gave, asking for either value only if it is missing. Use the user's local workspace and save a file only to a user-approved destination. Report the chosen schedule and destination after creating it. Resolve the bundled `dist/ibos.mjs` from the installed plugin directory and include its absolute path in the schedule when local shell access is available. That lets the local run call `node <absolute bundled path> report` if the MCP tool is unavailable in its context. Verify the file exists before including the path.

In apps other than Codex Desktop, verify that the scheduler can reach the local MCP server before scheduling a report. A cloud job cannot assume access to the signed-in local browser session.

Example request:

> Every day at 08:00 Asia/Jakarta, run locally in Codex desktop using iBOS Daily Departures. Get today’s WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

The scheduled run uses the same installed plugin and signed-in Ego Browser profile. It needs Codex desktop running and the user's machine awake and online. If the schedule cannot access the local plugin, ask the user to verify the local run environment in the desktop Automations view and that iBOS Daily Departures is enabled in the desktop plugin settings. Offer the report on demand in the local chat.
