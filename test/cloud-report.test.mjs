import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readReportPage } from '../src/live-departures.mjs';
import { requestedDate, generateReport, inspectPage } from '../cloud-report/report.mjs';

const date = '2040-02-29';
const reportUrl = `https://ibos.id/report_jadwal_harian?date=${date}`;
const credentials = { username: 'synthetic-user', password: 'synthetic-password' };

function loginDocument() {
  const input = (name, type) => ({
    tagName: 'INPUT', name, type, matches: () => false,
    checkVisibility: () => true, getClientRects: () => [{}],
  });
  const form = {
    method: 'post', action: 'https://ibos.id/login', enctype: 'application/x-www-form-urlencoded',
    getAttribute: () => '/login', hasAttribute: () => true,
    elements: [input('username', 'text'), input('password', 'password'),
      { ...input('csrf_token', 'hidden'), value: 'synthetic-token' }],
  };
  return {
    forms: [form], body: { innerText: 'Sign in' }, title: 'iBOS',
    querySelector: () => null, querySelectorAll: () => [],
  };
}

test('the actual login validator rejects changed actions, ambiguous fields and challenges', () => {
  assert.deepEqual(inspectPage('login', loginDocument()), [['csrf_token', 'synthetic-token']]);
  for (const change of [
    d => { d.forms[0].action = 'https://example.invalid/login'; },
    d => { d.forms[0].action = 'https://ibos.id/unexpected'; },
    d => { d.forms[0].method = 'get'; },
    d => { d.forms[0].elements.push(d.forms[0].elements[1]); },
    d => { d.forms[0].elements[1].checkVisibility = () => false; },
    d => { d.forms[0].elements[2].name = 'unexpected'; },
    d => { d.body.innerText = 'Masukkan kode verifikasi'; },
    d => { d.title = 'CAPTCHA'; },
  ]) {
    const doc = loginDocument();
    change(doc);
    assert.equal(inspectPage('login', doc), false);
  }
});

function reportDocument(displayedDate = date, malformed = false) {
  const form = {
    method: 'get',
    querySelector: (selector) => selector === '[name="route_id"]' ? {} : null,
  };
  const card = {
    querySelectorAll(selector) {
      switch (selector) {
        case '.card-header h2.mb-0': return [{ textContent: malformed ? '24:00' : '07:25' }];
        case '.card-header .lh-sm > small': return [{ textContent: 'Fable | <Wharf>' }];
        case '.card-header img[alt="Penumpang"]':
          return [{ parentElement: { querySelectorAll: () => [{ textContent: '3/19' }] } }];
        default: return [];
      }
    },
  };
  return {
    querySelectorAll(selector) {
      switch (selector) {
        case '#date': return [{ value: displayedDate, form }];
        case 'h3': return [{ textContent: 'Jadwal Harian' }];
        case '.card.h-100': return [card];
        default: return [];
      }
    },
  };
}

function response(url, status = 200, headers = {}, body = '<html></html>') {
  return {
    url: () => url,
    status: () => status,
    headers: () => ({ 'content-type': 'text/html', ...headers }),
    text: async () => body,
  };
}

function fixture({ postStatus = 302, location = '/dashboard', loginResponseUrl,
  loginResult = [['_token', 'synthetic-token']], landingResult = true,
  reportResult, errorAt } = {}) {
  const calls = [];
  const inspections = [];
  const client = {
    async fetch(url, options) {
      calls.push({ url, options });
      if (errorAt === calls.length) throw new Error('synthetic-private-diagnostic');
      switch (calls.length) {
        case 1: return response(loginResponseUrl ?? url);
        case 2: return response(url, postStatus, { location });
        case 3: return response(url);
        case 4: return response(url);
        default: throw new Error('Unexpected HTTP call');
      }
    },
  };
  const inspect = async (url, html, stage, requested) => {
    inspections.push({ url, html, stage, requested });
    if (stage === 'login') {
      if (loginResult instanceof Error) throw loginResult;
      return loginResult;
    }
    if (stage === 'landing') return landingResult;
    if (stage === 'report') return reportResult ?? readReportPage(requested, reportDocument(), new URL(url));
    throw new Error('Unexpected inspection stage');
  };
  return { calls, inspections, client, inspect };
}

function run(fixtureValues = {}, changes = {}) {
  const f = fixture(fixtureValues);
  return { f, result: generateReport({ date, ...credentials, client: f.client, inspect: f.inspect, ...changes }) };
}

test('valid date and synthetic signed-in report produce an escaped Markdown artifact', async () => {
  assert.equal(requestedDate(date), date);
  assert.match(requestedDate(''), /^\d{4}-\d{2}-\d{2}$/);
  const { f, result } = run();
  const markdown = await result;
  assert.match(markdown, /2040-02-29.*WIB/);
  assert.match(markdown, /07:25.*Fable.*&#124;.*&lt;Wharf&gt;.*3.*19/);
  assert.match(markdown, /Total passengers\s+\*\*3\*\*/);
  assert.ok(markdown.includes(reportUrl));
  assert.deepEqual(f.calls.map(({ url, options }) => [options.method, url]), [
    ['GET', 'https://ibos.id/login'],
    ['POST', 'https://ibos.id/login'],
    ['GET', 'https://ibos.id/dashboard'],
    ['GET', reportUrl],
  ]);
  for (const call of f.calls) assert.equal(call.options.maxRedirects, 0);
  const fields = f.calls[1].options.form;
  assert.equal(fields.get('username'), credentials.username);
  assert.equal(fields.get('password'), credentials.password);
  assert.equal(fields.get('_token'), 'synthetic-token');
});

test('invalid input fails before any HTTP request', async () => {
  for (const changes of [
    { date: '2040-02-30' },
    { date: '2040-02-29&x=1' },
    { username: '' },
    { password: '' },
  ]) {
    const { f, result } = run({}, changes);
    await assert.rejects(result);
    assert.equal(f.calls.length, 0);
  }
});

test('unverified login form, auth challenge, and wrong origin stop before credentials are sent', async () => {
  for (const values of [
    { loginResponseUrl: 'https://example.invalid/login' },
    { loginResult: new Error('synthetic CAPTCHA or MFA') },
    { loginResult: false },
    { loginResult: null },
  ]) {
    const { f, result } = run(values);
    await assert.rejects(result);
    assert.equal(f.calls.length, 1);
  }
});

test('redirects that could transmit secrets to an unexpected origin are refused', async () => {
  for (const values of [
    { postStatus: 200 },
    { postStatus: 303, location: '/mfa' },
    { postStatus: 302, location: '/login' },
    { postStatus: 302, location: '/dashboard?next=https://example.invalid' },
    { postStatus: 302, location: 'https://name@ibos.id/' },
    { postStatus: 307, location: 'https://example.invalid/' },
    { postStatus: 308, location: 'https://ibos.id/dashboard' },
    { postStatus: 302, location: 'https://example.invalid/' },
    { postStatus: 303, location: 'http://ibos.id/' },
  ]) {
    const { f, result } = run(values);
    await assert.rejects(result);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].options.maxRedirects, 0);
  }
});

test('unverified landing and altered report layout fail closed', async () => {
  for (const [values, expectedCalls] of [
    [{ landingResult: false }, 3],
    [{ reportResult: readReportPage(date, reportDocument('2040-02-28'), new URL(reportUrl)) }, 4],
    [{ reportResult: readReportPage(date, reportDocument(date, true), new URL(reportUrl)) }, 4],
    [{ reportResult: { status: 'empty' } }, 4],
  ]) {
    const { f, result } = run(values);
    await assert.rejects(result);
    assert.equal(f.calls.length, expectedCalls);
  }
});

test('transport and inspection errors do not expose private diagnostics or credentials', async () => {
  for (const values of [
    { errorAt: 1 }, { errorAt: 2 }, { errorAt: 3 }, { errorAt: 4 },
    { loginResult: new Error('synthetic-private-diagnostic') },
  ]) {
    const { result } = run(values);
    await assert.rejects(result, (error) => {
      assert.doesNotMatch(String(error), /synthetic-private-diagnostic|synthetic-user|synthetic-password/);
      return true;
    });
  }
});

test('workflow gates secrets on a private non-fork repository and locks setup', async () => {
  const workflow = await readFile(new URL('../cloud-report/.github/workflows/ibos-report.yml', import.meta.url), 'utf8');
  assert.match(workflow, /github\.event\.repository\.private\s*==\s*true/);
  assert.match(workflow, /github\.event\.repository\.fork\s*==\s*false/);
  for (const step of ['node report.mjs --check-date', 'node report.mjs --check-browser']) {
    assert.ok(workflow.includes(step) && workflow.indexOf(step) < workflow.indexOf('secrets.IBOS_USERNAME'));
  }
  assert.match(workflow, /contents:\s*read/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /npm ci\b/);
  assert.match(workflow, /retention-days:\s*1/);
  assert.match(workflow, /cron:\s*['"]17 0 \* \* \*['"]/);
  assert.deepEqual([...workflow.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]).sort(),
    ['IBOS_PASSWORD', 'IBOS_USERNAME']);
  for (const action of workflow.matchAll(/uses:\s*([^\s#]+)/g)) assert.match(action[1], /^[^@]+@[a-f0-9]{40}$/);

  const manifest = JSON.parse(await readFile(new URL('../cloud-report/package.json', import.meta.url)));
  const lock = JSON.parse(await readFile(new URL('../cloud-report/package-lock.json', import.meta.url)));
  const pinned = manifest.dependencies.playwright;
  assert.match(pinned, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages['node_modules/playwright'].version, pinned);
  assert.match(lock.packages['node_modules/playwright'].integrity, /^sha512-/);
  assert.match(lock.packages['node_modules/playwright-core'].integrity, /^sha512-/);
});
