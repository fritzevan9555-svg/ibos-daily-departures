---
name: ibos-daily-report
description: Use when someone wants to connect their iBOS account, work with iBOS admin sections or trip schedules, read Jadwal Harian, or schedule daily reports.
---

# iBOS daily departures

Use `list_live_departures` for the user's daily iBOS departures, passenger counts, and capacity. The optional report date is a real calendar date in `YYYY-MM-DD` format and defaults to today in `Asia/Jakarta`. Show the date, departure times in Western Indonesia Time (WIB), routes, displayed passenger counts and capacity, totals, and the source report link. Present capacity and passenger count as shown on the report.

## Connect the account

1. Use a local host with the plugin installed and local MCP enabled. Install and onboard Ego Browser on the same computer. ZIP-based hosts need Node.js 24 or newer on the host's PATH. On macOS, the tool can find Ego Browser in `~/.local/bin/ego-browser` after a PATH lookup fails. [Ego Browser download](https://lite.ego.app/download)
2. Have the user open [iBOS](https://ibos.id) in Ego Browser, sign in manually, and check they can open **Jadwal Harian**. Keep credentials and session material in the browser. Switching iBOS accounts means switching the signed-in browser session.
3. On request, verify the connection with a live report in the current local chat. If sign-in expired, the origin differs, or the report layout cannot be verified, report the failure and have the user sign in again and confirm report access in Ego Browser. Use the fixed iBOS report source through the plugin. Keep business data in the report response or a local file the user requests.

## iBOS administration

Use `list_ibos_admin_sections` when the user asks what admin screens their signed-in account can open. A visible section does not establish permission to perform every action on that screen. Use `prepare_ibos_trip` for a single dated departure. Collect the requested date, WIB time, exact route and crew row labels, and optional description. The tool prepares the live form. Ask the user to review the draft, supply any remaining fields, and use **Save** in iBOS. Report the trip as saved only when the user or iBOS confirms it.

For other iBOS operations, when the host provides local browser controls, use the user's signed-in browser and iBOS menus. Identify the requested record and action from the visible site, follow the host's approval and handoff rules, and verify the result in iBOS. Ask for the necessary details when the target or intended change is unclear. If the host has access only to the local MCP tools, use them for the supported workflows and guide the user to the relevant iBOS screen for other actions.

## Schedule only when requested

Verify a live read with `list_live_departures` in the current chat before creating a schedule. Use the desktop scheduler for local execution. Use the run time and timezone the user gave, asking for either value only if it is missing. Use the user's local workspace and save a file only to a user-approved destination. Report the chosen schedule and destination after creating it. Resolve the bundled `dist/ibos.mjs` from the installed plugin directory and include its absolute path in the schedule when local shell access is available. That lets the local run call `node <absolute bundled path> report` if the MCP tool is unavailable in its context. Verify the file exists before including the path.

In apps other than Codex Desktop, verify that the scheduler can reach the local MCP server before scheduling a report. A cloud job cannot assume access to the signed-in local browser session.

Example request:

> Every day at 08:00 Asia/Jakarta, run locally in Codex desktop using iBOS Daily Departures. Get today’s WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

The scheduled run uses the same installed plugin and signed-in Ego Browser profile. It needs Codex desktop running and the user's machine awake and online. If the schedule cannot access the local plugin, ask the user to verify the local run environment in the desktop Automations view and that iBOS Daily Departures is enabled in the desktop plugin settings. Offer the report on demand in the local chat.
