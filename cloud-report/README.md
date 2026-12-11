# iBOS daily report for a private GitHub repository

This starter creates a Markdown report as a GitHub Actions run artifact. It is intended for a **new private repository that is not a fork** on GitHub.com. The report can contain business-sensitive information. Anyone with access to the run artifact can read it, so limit repository access accordingly.

## Prepare the starter

The release packager must copy `src/live-departures.mjs` and `src/dates.mjs` from the parent connector into `src/` at the starter root. These are the existing report parser, formatter, and date helpers. The assembled starter has this layout, with `.github` included when copying files.

```text
.github/workflows/ibos-report.yml
README.md
package.json
package-lock.json
report.mjs
src/live-departures.mjs
src/dates.mjs
```

When assembling from a source checkout, copy the contents of `cloud-report/` into a staging directory and add `src/live-departures.mjs` and `src/dates.mjs` from the connector checkout at the paths above. Exclude temporary development files and `node_modules`. Use the assembled release archive if one is provided.

## Install

1. Create a new private GitHub repository and confirm it is not a fork. Add the assembled starter files at its root, including the hidden `.github` directory, on the default branch.
2. In the repository settings, open **Secrets and variables**, then **Actions**, and add repository secrets named `IBOS_USERNAME` and `IBOS_PASSWORD`. Use credentials authorized for the iBOS report. Enter them directly in GitHub and do not place them in chat, repository files, local files, or logs.
3. Enable GitHub Actions for the private repository if necessary. The workflow runs daily at 00:17 UTC, which is 07:17 WIB. Edit the cron expression in `.github/workflows/ibos-report.yml` if a different schedule is needed.
4. To run it manually, open **Actions**, select **iBOS daily report**, and choose **Run workflow** on the default branch. Leave the optional date blank for the current Jakarta date, or enter a real calendar date in `YYYY-MM-DD` format.
5. Open the completed run and download the `ibos-daily-report` artifact. It contains `report.md` and is retained for one day, subject to the repository's artifact settings.

The job checks that the repository is private and is not a fork before any step runs. It also restricts execution to the default branch. The workflow grants read-only repository contents permission, does not persist checkout credentials, and supplies the two secrets only to the report step. Scheduled runs require the workflow to exist on the default branch. Keep this repository private, review changes to its workflow and dependencies, and restrict who can modify them.

## How it works

The runner installs the locked Playwright dependency and Chromium. It uses an isolated request context for the ordinary iBOS sign-in form, with automatic redirects disabled, and parses static HTML in an offline Chromium page. No browser session is saved. Unexpected sign-in forms, a different origin, CAPTCHA, MFA, scripts needed for sign-in, and unverified report layouts cause the run to stop. An empty report without a verified empty state also stops the run. The run does not solve challenges or bypass additional authentication.

If a run fails, check the generic failure message and the Actions configuration. Confirm the account can access the report directly and that its sign-in does not require an additional challenge. Do not paste credentials, cookies, private page contents, or raw diagnostics into issues or chat. If the iBOS form or report layout changes, the starter may need a reviewed update before it can run again.

The starter has not been tested with production credentials. Each run tests the browser against synthetic HTML before the report step receives secrets. To repeat that check in the assembled starter, use Node.js 24.24.0, run `npm ci --ignore-scripts`, then `./node_modules/.bin/playwright install --only-shell chromium` and `node report.mjs --check-browser`. The test needs no iBOS account. Keep Node.js, Playwright and action pins up to date through reviewed changes.

The supported sign-in response is a single HTTP 302 or 303 redirect to the same site's root, `/home`, `/dashboard` or `/admin`, with an optional trailing slash and no query or fragment. Other destinations, additional redirects and sign-in pages returned with HTTP 200 stop the run. The report must be present in the HTML returned by the server.
