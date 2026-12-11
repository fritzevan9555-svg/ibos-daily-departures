import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';

// Releases contain their own src/. Only development imports use the parent checkout.
const source = new URL(existsSync(new URL('./src/', import.meta.url)) ? './src/' : '../src/', import.meta.url);
const { jakartaDate, validateDate } = await import(new URL('dates.mjs', source));
const { readReportPage, getLiveDepartures, formatLiveReport } = await import(new URL('live-departures.mjs', source));

const origin = 'https://ibos.id';
const login = origin + '/login';
const offlineOptions = { offline: true, javaScriptEnabled: false, serviceWorkers: 'block' };
const failure = 'Cannot verify iBOS sign-in or report. Check access, challenges and page layout.';

export function requestedDate(input) {
  return validateDate(input === '' || input === undefined ? jakartaDate() : input);
}

// Runs in an offline Chromium document, with no account credentials in the DOM.
export function inspectPage(stage, doc = document) {
  const challenge = /captcha|turnstile|one[- ]time|two[- ](?:step|factor)|multi[- ]factor|\b(?:otp|mfa|2fa|totp)\b|verification code|authenticator|security key|kode (?:otp|verifikasi)|verifikasi dua|verify (?:your|you are)|challenge-platform/i;
  if (!doc.body || doc.querySelector('base, iframe, frame, object, embed, meta[http-equiv="refresh" i], [autocomplete="one-time-code" i]') ||
      challenge.test(doc.body.innerText) || challenge.test(doc.title) ||
      [...doc.querySelectorAll('script, input, form, [id], [class], [data-sitekey]')].some(node =>
        node.hasAttribute('data-sitekey') || (node.tagName === 'SCRIPT' && challenge.test(node.textContent)) ||
        ['id', 'class', 'src', 'name', 'action', 'placeholder'].some(key =>
          challenge.test((node.getAttribute(key) || '').replaceAll('_', '-'))))) return false;

  if (stage !== 'login') {
    return !doc.querySelector('input[type="password" i], form[action*="/login" i], input[name="username"]');
  }

  if (doc.forms.length !== 1 || doc.querySelector('[formaction], [formmethod], [formtarget], [formenctype], [form], [onsubmit]')) return false;
  const form = doc.forms[0];
  if (form.method !== 'post' || !form.hasAttribute('action') || form.action !== 'https://ibos.id/login' ||
      !['/login', 'https://ibos.id/login'].includes(form.getAttribute('action')) ||
      form.enctype !== 'application/x-www-form-urlencoded' || (form.target && form.target !== '_self')) return false;

  const fields = [...form.elements];
  for (const name of ['username', 'password']) {
    const matches = fields.filter(node => node.name === name);
    const field = matches[0];
    if (matches.length !== 1 || field.tagName !== 'INPUT' || field.type !== (name === 'username' ? 'text' : 'password') ||
        field.matches(':disabled, [readonly]') || !field.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
        !field.getClientRects().length) return false;
  }
  // Only carry a form's CSRF field back to the same endpoint.
  const hidden = [];
  for (const field of fields) {
    if (['username', 'password'].includes(field.name)) continue;
    if (field.type === 'hidden' && field.name && !field.disabled) {
      if (!/^(?:_token|_?csrf(?:_?token|middlewaretoken)?)$/i.test(field.name) || hidden.length || !field.value) return false;
      hidden.push([field.name, field.value]);
    } else if (!['submit', 'button', 'hidden'].includes(field.type) &&
               !(field.type === 'checkbox' && !field.checked && !field.required && /^remember/i.test(field.name))) return false;
  }
  return hidden;
}

export async function inspectHTML(context, url, html, stage, date) {
  const page = await context.newPage();
  try {
    // Fulfill the document entirely from memory. No live browser navigation or subresources.
    await page.route('**/*', route => {
      const request = route.request();
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame() || request.url() !== url) return route.abort();
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" },
        body: html,
      });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
    if (page.url() !== url) return false;
    const checked = await page.evaluate(inspectPage, stage);
    if (!checked || stage !== 'report') return checked;
    if (!await page.locator('.card.h-100 .card-header h2.mb-0').first().isVisible()) return false;
    return await page.evaluate(readReportPage, date);
  } finally {
    await page.close();
  }
}

export async function generateReport({ date, username, password, client, inspect }) {
  try {
    validateDate(date);
    if (!username?.trim() || !password) throw new Error();
    const report = origin + '/report_jadwal_harian?date=' + date;
    const options = { maxRedirects: 0, maxRetries: 0, timeout: 25000 };
    async function read(url, stage) {
      const response = await client.fetch(url, { ...options, method: 'GET' });
      if (response.url() !== url || response.status() !== 200 ||
          !/^text\/html(?:;|$)/i.test(response.headers()['content-type']) || response.headers().refresh) throw new Error();
      return inspect(url, await response.text(), stage, date);
    }

    const hidden = await read(login, 'login');
    if (!Array.isArray(hidden)) throw new Error();
    const form = new FormData();
    for (const [key, value] of hidden) form.append(key, value);
    form.set('username', username);
    form.set('password', password);
    // The only credential-bearing request has a constant destination. Never replay it.
    const result = await client.fetch(login, {
      ...options, method: 'POST', form, headers: { Origin: origin, Referer: login },
    });
    if (result.url() !== login || ![302, 303].includes(result.status())) throw new Error();
    const location = result.headers().location;
    if (!location || result.headers().refresh) throw new Error();
    const landing = new URL(location, login);
    if (landing.origin !== origin || landing.username || landing.password || landing.search || landing.hash ||
        !/^\/(?:(?:dashboard|home|admin)\/?)?$/.test(landing.pathname)) throw new Error();
    if (await read(landing.href, 'landing') !== true) throw new Error();

    const payload = await read(report, 'report');
    if (payload?.status !== 'ok' || payload.date !== date) throw new Error();
    // Reuse the connector's validation, sorting and totals through its injectable runner.
    const verified = await getLiveDepartures(date, async () => ({
      stdout: 'IBOS_LIVE_REPORT_JSON ' + JSON.stringify(payload), stderr: '',
    }));
    const markdown = formatLiveReport(verified);
    if (verified.departures.some(({ route }) => route.includes(password) || route.includes(username))) throw new Error();
    return markdown;
  } catch {
    throw new Error(failure);
  }
}

// Run the packaged browser and shared parser against synthetic HTML before secret injection.
async function checkBrowser(context) {
  const { default: assert } = await import('node:assert/strict');
  const html = `<form method="post" action="/login">
    <input type="hidden" name="csrf_token" value="fixture">
    <input type="text" name="username"><input type="password" name="password">
    <button type="submit">Sign in</button></form>`;
  const inspect = body => inspectHTML(context, login, body, 'login');
  assert.deepEqual(await inspect(html), [['csrf_token', 'fixture']]);
  for (const changed of [
    html.replace('/login', 'https://other.invalid/login'),
    html.replace('/login', '/other'),
    html.replace('post', 'get'),
    html.replace('<button', '<button formaction="https://other.invalid/"'),
    html.replace('type="text"', 'type="text" hidden'),
    html.replace('</form>', '<input name="otp"></form>'),
    html + '<div class="g-recaptcha"></div>',
    html + '<p>Enter a verification code</p>',
  ]) assert.equal(await inspect(changed), false);

  const date = '2040-02-29';
  const report = 'https://ibos.id/report_jadwal_harian?date=' + date;
  const document = `<h3>Jadwal harian</h3>
    <form method="get"><input id="date" value="${date}"><select name="route_id"></select></form>
    <div class="card h-100"><div class="card-header">
      <h2 class="mb-0">07:25</h2><div class="lh-sm"><small>Fable Wharf – Paper Hill</small></div>
      <div><img alt="Penumpang"><span>3 / 19</span></div>
    </div></div>`;
  const parsed = await inspectHTML(context, report, document, 'report', date);
  assert.deepEqual(parsed, { status: 'ok', date, departures: [
    { departureTime: '07:25', route: 'Fable Wharf – Paper Hill', passengers: 3, capacity: 19 },
  ] });
  assert.equal(await inspectHTML(context, report, document + '<p>MFA required</p>', 'report', date), false);
}

async function main() {
  const date = requestedDate(process.env.REPORT_DATE);
  if (process.argv[2] === '--check-date') return;
  if (process.argv[2] === '--check-browser') {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch();
    try {
      await checkBrowser(await browser.newContext(offlineOptions));
    } finally {
      await browser.close();
    }
    return;
  }
  if (process.env.GITHUB_ACTIONS !== 'true' || !['schedule', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME)) throw new Error();
  const { repository } = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (repository?.private !== true || repository.fork !== false ||
      process.env.GITHUB_REF !== 'refs/heads/' + repository.default_branch) throw new Error();
  const { IBOS_USERNAME: username, IBOS_PASSWORD: password } = process.env;
  delete process.env.IBOS_USERNAME;
  delete process.env.IBOS_PASSWORD;
  if (!username?.trim() || !password) throw new Error();
  const { chromium, request } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(offlineOptions);
    const client = await request.newContext();
    try {
      const markdown = await generateReport({ date, username, password, client, inspect: inspectHTML.bind(null, context) });
      await writeFile('report.md', markdown, { flag: 'wx', mode: 0o600 });
    } finally {
      await client.dispose();
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  main().catch(() => {
    if (process.argv[2] === '--check-date') console.error('Use a real date in YYYY-MM-DD format or leave it blank.');
    else if (process.argv[2] === '--check-browser') console.error('Offline Chromium or the synthetic report check failed.');
    else console.error(failure);
    process.exitCode = 1;
  });
}
