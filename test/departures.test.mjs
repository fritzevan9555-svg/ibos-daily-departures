import test from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { formatLiveReport, getLiveDepartures, readReportPage } from '../src/live-departures.mjs';
import { runLiveReport } from '../src/index.mjs';
import { jakartaDate, validateDate } from '../src/dates.mjs';

const date = '2040-02-29';
const sourceUrl = `https://ibos.id/report_jadwal_harian?date=${date}`;

function card({ time = '07:25', route = 'Fable Wharf – Paper Hill', ratio = ' 3 / 19 ' } = {}) {
  const fields = {
    '.card-header h2.mb-0': [{ textContent: time }],
    '.card-header .lh-sm > small': [{ textContent: route }],
    '.card-header img[alt="Penumpang"]': [{
      parentElement: { querySelectorAll: (selector) => selector === 'span' ? [{ textContent: ratio }] : [] },
    }],
  };
  return { querySelectorAll: (selector) => fields[selector] ?? [] };
}

function reportDocument(cards, displayedDate = date) {
  const form = {
    method: 'get',
    querySelector: (selector) => selector === '[name="route_id"]' ? {} : null,
  };
  return {
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      switch (selector) {
        case '#date': return [{ value: displayedDate, form }];
        case 'h3': return [{ textContent: 'Jadwal harian' }];
        case '.card.h-100': return cards;
        default: return [];
      }
    },
  };
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function fakeBrowser(doc, location = new URL(sourceUrl)) {
  const names = [];
  const finished = [];
  const evaluations = [];
  async function execute(file, args, options) {
    assert.equal(file, 'ego-browser');
    assert.deepEqual(args.slice(0, 2), ['nodejs', '-e']);
    assert.equal(options.shell, false);
    assert.ok(options.timeout >= 45_000 && options.timeout <= 65_000);
    assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 4 * 1024 * 1024);
    const lines = ['Synthetic CLI progress'];
    await new AsyncFunction('taskSpace', 'console', args[2])(async (name) => {
      names.push(name);
      return {
        page(label) {
          assert.equal(label, 'p1');
          return {
            async goto(url) { assert.equal(url, sourceUrl); },
            async waitForSelector(selector, { state, timeout }) {
              assert.match(selector, /^loc=css:.*\.card/);
              if (doc.querySelectorAll('.card.h-100').length > 1 && !selector.endsWith(' >> nth=0')) {
                throw new Error('Locator matched multiple departures');
              }
              assert.equal(state, 'visible');
              assert.ok(timeout > 0 && timeout < options.timeout);
            },
            async evaluate(fn, input) {
              evaluations.push(input);
              return fn(input, doc, location);
            },
          };
        },
        async finish(options) { finished.push(options); },
      };
    }, { log: (line) => lines.push(line) });
    return { stdout: '', stderr: lines.join('\n') };
  }
  return { execute, names, finished, evaluations };
}

test('browser extraction and runner expose only aggregate fields, sorted by time with stable ties', async () => {
  const browser = fakeBrowser(reportDocument([
    card({ time: '18:03', ratio: '2/8' }),
    card(),
    card({ route: 'Kite Yard – Chalk Dock', ratio: '0/11' }),
  ]));
  const result = await getLiveDepartures(date, browser.execute);
  assert.deepEqual(result, {
    mode: 'live',
    date,
    timezone: 'Asia/Jakarta',
    sourceUrl,
    departures: [
      { departureTime: '07:25', route: 'Fable Wharf – Paper Hill', passengers: 3, capacity: 19 },
      { departureTime: '07:25', route: 'Kite Yard – Chalk Dock', passengers: 0, capacity: 11 },
      { departureTime: '18:03', route: 'Fable Wharf – Paper Hill', passengers: 2, capacity: 8 },
    ],
    totals: { departures: 3, passengers: 5, capacity: 38 },
  });
  await getLiveDepartures(date, browser.execute);
  assert.equal(new Set(browser.names).size, 2);
  assert.deepEqual(browser.finished, [{ keep: [] }, { keep: [] }]);
});

test('one malformed card makes the whole report unavailable', async () => {
  for (const invalid of [
    card({ time: '24:00' }),
    card({ route: '  ' }),
    card({ ratio: '3 of 12' }),
    card({ ratio: '1/999999999999999999' }),
    { querySelectorAll: () => [] },
  ]) {
    const browser = fakeBrowser(reportDocument([card(), invalid]));
    await assert.rejects(getLiveDepartures(date, browser.execute), /unavailable.*layout/i);
    assert.deepEqual(browser.finished, [{ keep: [] }]);
  }
});

test('mismatched displayed date and missing cards fail closed', async () => {
  for (const [document, error] of [
    [reportDocument([card()], '2040-02-28'), /unavailable.*date/i],
    [reportDocument([]), /unavailable.*no departure/i],
  ]) {
    await assert.rejects(getLiveDepartures(date, fakeBrowser(document).execute), error);
  }
});

test('browser extraction stops before reading DOM on origin or path mismatch', async () => {
  const document = { querySelectorAll: () => assert.fail('Unexpected DOM access') };
  for (const redirected of ['https://ibos.id/login', 'https://example.invalid/report_jadwal_harian']) {
    const browser = fakeBrowser(document, new URL(redirected));
    await assert.rejects(getLiveDepartures(date, browser.execute), /sign in.*iBOS.*Ego Browser/i);
    assert.deepEqual(browser.finished, [{ keep: [] }]);
  }
  assert.equal(typeof readReportPage, 'function');
});

test('invalid CLI date cannot reach the reader', async () => {
  await assert.rejects(runLiveReport(['2040-02-30'], () => assert.fail('Reader called')), /real calendar date/i);
});

test('Markdown shows WIB, counts and source and escapes route table and HTML syntax', async () => {
  const route = 'Fable | <b>Wharf</b> & [Annex](https://example.invalid)';
  const result = await getLiveDepartures(date, fakeBrowser(reportDocument([card({ route })])).execute);
  const markdown = formatLiveReport(result);
  assert.match(markdown, /2040-02-29.*WIB/);
  assert.match(markdown, /\| 07:25 \| .* \| 3 \| 19 \|/);
  assert.match(markdown, /Fable (?:\\\||&#124;) &lt;b&gt;Wharf&lt;\/b&gt; &amp;/);
  assert.doesNotMatch(markdown, /\[Annex\]\(https:\/\/example\.invalid\)|<b>/);
  assert.match(markdown, /Total departures.*1/);
  assert.match(markdown, /Total passengers.*3/);
  assert.match(markdown, /Total capacity.*19/);
  assert.ok(markdown.includes(`](${sourceUrl})`));
});

test('child process failures and unmarked output cannot leak CLI data', async () => {
  const secret = 'synthetic-private-diagnostic';
  for (const execute of [
    async () => { throw Object.assign(new Error(secret), { stderr: secret }); },
    async () => ({ stdout: secret, stderr: secret }),
  ]) {
    await assert.rejects(getLiveDepartures(date, execute), (error) =>
      /unavailable/i.test(error.message) && !error.message.includes(secret));
  }
});

test('macOS retries the installed Ego Browser path only when PATH lookup fails', async (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', platform));
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const calls = [];
  const marker = 'IBOS_LIVE_REPORT_JSON ' + JSON.stringify({
    status: 'ok', date, departures: [{ departureTime: '07:25', route: 'Fable Wharf', passengers: 3, capacity: 19 }],
  });
  const result = await getLiveDepartures(date, async (file, args, options) => {
    calls.push({ file, args, options });
    if (calls.length === 1) throw Object.assign(new Error('private diagnostic'), { code: 'ENOENT' });
    return { stdout: marker, stderr: '' };
  });
  assert.equal(result.totals.departures, 1);
  assert.deepEqual(calls.map(({ file }) => file), ['ego-browser', join(homedir(), '.local', 'bin', 'ego-browser')]);
  assert.deepEqual(calls[0].args, calls[1].args);
  assert.deepEqual(calls[0].options, calls[1].options);
  assert.equal(calls[1].options.shell, false);

  let attempts = 0;
  await assert.rejects(getLiveDepartures(date, async () => {
    attempts++;
    throw Object.assign(new Error('private diagnostic'), { code: 'EACCES' });
  }), (error) => /unavailable/i.test(error.message) && !error.message.includes('private diagnostic'));
  assert.equal(attempts, 1);

  attempts = 0;
  await assert.rejects(getLiveDepartures(date, async () => {
    attempts++;
    throw Object.assign(new Error('private diagnostic'), { code: attempts === 1 ? 'ENOENT' : 'EACCES' });
  }), (error) => /unavailable/i.test(error.message) && !error.message.includes('private diagnostic'));
  assert.equal(attempts, 2);

  Object.defineProperty(process, 'platform', { value: 'linux' });
  attempts = 0;
  await assert.rejects(getLiveDepartures(date, async () => {
    attempts++;
    throw Object.assign(new Error('private diagnostic'), { code: 'ENOENT' });
  }), /Ego Browser.*PATH/i);
  assert.equal(attempts, 1);
});

test('date validation uses the calendar and the default changes at midnight WIB', () => {
  assert.equal(jakartaDate(new Date('2040-02-28T16:59:59Z')), '2040-02-28');
  assert.equal(jakartaDate(new Date('2040-02-28T17:00:00Z')), date);
  assert.equal(validateDate(date), date);
  for (const invalid of ['2041-02-29', '2040-04-31', '2040-2-29', '2040-02-29&route_id=1', null]) {
    assert.throws(() => validateDate(invalid), /real calendar date/i);
  }
});

test('an unknown report layout stops with manual sign-in instructions', async () => {
  const document = { querySelectorAll: () => [] };
  await assert.rejects(getLiveDepartures(date, fakeBrowser(document).execute),
    /layout.*sign in.*Ego Browser/i);
});

test('only a unique, validated result marker on either CLI stream is accepted', async () => {
  const fixture = {
    status: 'ok',
    date,
    departures: [{
      departureTime: '07:25', route: 'Fable Wharf', passengers: 3, capacity: 19,
      passengerName: 'Synthetic Private Field',
    }],
  };
  const marked = (payload) => 'IBOS_LIVE_REPORT_JSON ' + JSON.stringify(payload);
  const read = (stdout, stderr = '') => getLiveDepartures(date, async () => ({ stdout, stderr }));
  const result = await read(marked(fixture));
  assert.deepEqual(result.departures, [{
    departureTime: '07:25', route: 'Fable Wharf', passengers: 3, capacity: 19,
  }]);
  assert.deepEqual(await read('', marked(fixture)), result);
  await assert.rejects(read(marked(fixture), marked(fixture)), /unavailable/i);
  await assert.rejects(read('IBOS_LIVE_REPORT_JSON {'), /unavailable/i);
  await assert.rejects(read(marked({ ...fixture, date: '2040-02-28' })), /date/i);
  await assert.rejects(read(marked({
    ...fixture, departures: [{ ...fixture.departures[0], passengers: -1 }],
  })), /layout/i);
});
