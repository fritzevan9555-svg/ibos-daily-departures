# iBOS Daily Departures

A local Codex plugin for iBOS users with permission to view the daily departures report. It reads departure times, routes, passenger counts, and capacity from the report in your signed-in Ego Browser profile. This is an independent integration for iBOS users.

## Install

You need Node.js 24 or newer, a recent Codex desktop app with its CLI, and [Ego Browser 2.2.1](https://lite.ego.app/) installed and onboarded. Make sure `node` and `ego-browser` are on the PATH available to Codex desktop.

```sh
codex plugin marketplace add fritzevan9555-svg/ibos-daily-departures
codex plugin add ibos-daily-departures@ibos-tools
```

Launch or restart Codex desktop after installing. The plugin ships as a single Node bundle with its runtime dependencies included.

## Connect and get a report

1. Open [iBOS](https://ibos.id) in Ego Browser and sign in manually with a report-enabled account. Confirm that the **Jadwal Harian** report opens.
2. In a local Codex desktop chat, ask:

   > Use iBOS Daily Departures to verify my connection by reading today’s daily departures report. Show the report date, departures, source, and totals.

3. Use the same signed-in Ego Browser profile for subsequent reports. To switch accounts, switch the signed-in iBOS session in Ego Browser and verify the connection again.

The report date defaults to today in `Asia/Jakarta`. To retrieve another date, give it in `YYYY-MM-DD` format. Report times are shown in Western Indonesia Time (WIB). The plugin reads the report with a GET request and returns its displayed counts and capacity. Business data stays in the report response or in a local file you request. If your session expires, reopen iBOS in Ego Browser, sign in, and retry. If the error persists, verify that your account can open **Jadwal Harian**.

## Schedule a daily report

After a successful report in the current chat, ask Codex desktop to create a recurring local automation. Choose the run time and timezone, and give a local workspace or output directory if you want a saved copy. For example:

> Every day at 08:00 Asia/Jakarta, run locally in Codex desktop using iBOS Daily Departures. Get today’s WIB report and show the source, total departures, passengers, and capacity. Save a Markdown copy in the local directory I approve. Keep the report local.

Review the run time, timezone, and local execution environment in Codex desktop’s Automations view. The scheduled run needs the same locally installed plugin and signed-in Ego Browser profile, with your machine awake and online and Codex desktop running. If a scheduled run cannot access the local plugin, verify the automation’s local environment and that iBOS Daily Departures is enabled in Codex desktop’s plugin settings. You can still request the report on demand in a local Codex chat.

## Contribute

From a source checkout, run:

```sh
npm ci
npm run build
npm test
```

The build regenerates `plugins/ibos-daily-departures/dist/ibos.mjs` and `plugins/ibos-daily-departures/THIRD_PARTY_NOTICES.txt`. Include both outputs with changes that affect them. Tests use synthetic data and exercise the shipped bundle from outside the checkout.

From a checkout, use the bundled CLI directly. Supply an optional `YYYY-MM-DD` argument after `report`. The command writes the report to stdout.

```sh
node plugins/ibos-daily-departures/dist/ibos.mjs report
```

From the root of an unpacked plugin, run `node dist/ibos.mjs report`.

From the installed plugin directory, use `node dist/ibos.mjs report`.
