import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { jakartaDate, validateDate } from './dates.mjs';

const reportUrl = 'https://ibos.id/report_jadwal_harian';
const timezone = 'Asia/Jakarta';
const outputMarker = 'IBOS_LIVE_REPORT_JSON ';
const runEgoBrowser = promisify(execFile);
const unavailable = 'iBOS daily report unavailable';
const signIn = 'Sign in to iBOS directly in Ego Browser and retry.';
const errors = new Map([
  ['auth', `${unavailable}. ${signIn}`],
  ['missing', `${unavailable}. The signed-in report layout could not be verified. ${signIn}`],
  ['date', `${unavailable}. The displayed date differs from the requested date.`],
  ['empty', `${unavailable}. The report showed no departure cards and no verified empty state. ${signIn}`],
  ['layout', `${unavailable}. The departure card layout or values could not be verified. ${signIn}`],
  ['browser', `${unavailable}. Ego Browser could not complete the report read. ${signIn}`],
]);

// Serialized by the runner and evaluated in the report page without Node state.
export function readReportPage(date, doc = document, pageLocation = location) {
  if (pageLocation.origin !== 'https://ibos.id' || pageLocation.pathname !== '/report_jadwal_harian') {
    return { status: 'auth' };
  }

  const dates = doc.querySelectorAll('#date');
  const dateInput = dates[0];
  const isReport = Array.from(doc.querySelectorAll('h3')).some((heading) =>
    heading.textContent.trim().toLowerCase() === 'jadwal harian');
  if (!isReport || dates.length !== 1 || dateInput.form?.method.toLowerCase() !== 'get' ||
      !dateInput.form.querySelector('[name="route_id"]')) {
    return { status: 'missing' };
  }
  if (dateInput.value !== date) return { status: 'date' };

  const cards = doc.querySelectorAll('.card.h-100');
  if (cards.length === 0) return { status: 'empty' };

  const departures = [];
  for (const card of cards) {
    const times = card.querySelectorAll('.card-header h2.mb-0');
    const routes = card.querySelectorAll('.card-header .lh-sm > small');
    const icons = card.querySelectorAll('.card-header img[alt="Penumpang"]');
    const counts = icons[0]?.parentElement?.querySelectorAll('span');
    if (times.length !== 1 || routes.length !== 1 || icons.length !== 1 || counts?.length !== 1) {
      return { status: 'layout' };
    }

    const departureTime = times[0].textContent.trim();
    const route = routes[0].textContent.trim();
    const ratio = /^(\d+)\s*\/\s*(\d+)$/.exec(counts[0].textContent.trim());
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(departureTime) ||
        !route || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(route) || !ratio) {
      return { status: 'layout' };
    }

    const passengers = Number(ratio[1]);
    const capacity = Number(ratio[2]);
    if (!Number.isSafeInteger(passengers) || !Number.isSafeInteger(capacity)) {
      return { status: 'layout' };
    }
    departures.push({ departureTime, route, passengers, capacity });
  }

  return { status: 'ok', date: dateInput.value, departures };
}

function browserScript(date, sourceUrl) {
  const taskName = `ibos-live-${randomUUID()}`;
  return `
const task = await taskSpace(${JSON.stringify(taskName)});
let payload;
try {
  const page = task.page("p1");
  let deadline;
  try {
    await Promise.race([
      page.goto(${JSON.stringify(sourceUrl)}),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Navigation timeout')), 25_000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
  const ready = await page.waitForSelector('loc=css:.card.h-100 .card-header h2.mb-0 >> nth=0', {
    state: 'visible',
    timeout: 10_000,
  }).then(() => true, () => false);
  payload = await page.evaluate(${readReportPage.toString()}, ${JSON.stringify(date)});
  if (!ready && payload?.status === 'ok') payload = { status: 'layout' };
} catch {
  payload = { status: 'browser' };
} finally {
  await task.finish({ keep: [] });
}
console.log(${JSON.stringify(outputMarker)} + JSON.stringify(payload));
`;
}

function parseOutput(stdout) {
  const marked = stdout.split(/\r?\n/).filter((line) => line.startsWith(outputMarker));
  if (marked.length !== 1) throw new Error(errors.get('browser'));
  try {
    return JSON.parse(marked[0].slice(outputMarker.length));
  } catch {
    throw new Error(errors.get('browser'));
  }
}

export async function getLiveDepartures(date = jakartaDate(), execute = runEgoBrowser) {
  validateDate(date);
  const sourceUrl = `${reportUrl}?date=${date}`;

  let output;
  try {
    const args = ['nodejs', '-e', browserScript(date, sourceUrl)];
    const options = {
      encoding: 'utf8',
      shell: false,
      timeout: 55_000,
      maxBuffer: 2 * 1024 * 1024,
    };
    try {
      output = await execute('ego-browser', args, options);
    } catch (error) {
      if (error?.code !== 'ENOENT' || process.platform !== 'darwin') throw error;
      output = await execute(join(homedir(), '.local', 'bin', 'ego-browser'), args, options);
    }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`${unavailable}. Ensure Ego Browser is installed and ego-browser is on PATH.`);
    }
    throw new Error(errors.get('browser'));
  }

  const payload = parseOutput([output.stdout, output.stderr].join('\n'));
  if (payload?.status !== 'ok') throw new Error(errors.get(payload?.status) ?? errors.get('browser'));
  if (payload.date !== date) throw new Error(errors.get('date'));
  if (!Array.isArray(payload.departures) || payload.departures.length === 0) throw new Error(errors.get('layout'));

  const totals = { departures: payload.departures.length, passengers: 0, capacity: 0 };
  const departures = payload.departures.map((record) => {
    const { departureTime, route, passengers, capacity } = record ?? {};
    if (typeof departureTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(departureTime) ||
        typeof route !== 'string' || !route || route !== route.trim() ||
        /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(route) ||
        !Number.isSafeInteger(passengers) || passengers < 0 ||
        !Number.isSafeInteger(capacity) || capacity < 0) {
      throw new Error(errors.get('layout'));
    }
    totals.passengers += passengers;
    totals.capacity += capacity;
    return { departureTime, route, passengers, capacity };
  }).sort((a, b) => a.departureTime.localeCompare(b.departureTime));

  if (!Number.isSafeInteger(totals.passengers) || !Number.isSafeInteger(totals.capacity)) {
    throw new Error(errors.get('layout'));
  }
  return { mode: 'live', date, timezone, sourceUrl, departures, totals };
}

function escapeRoute(route) {
  return route
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;')
    .replace(/[\\`*_[\]~!]/g, '\\$&');
}

export function formatLiveReport(result) {
  const rows = result.departures.map(({ departureTime, route, passengers, capacity }) =>
    `| ${departureTime} | ${escapeRoute(route)} | ${passengers} | ${capacity} |`);
  return [
    '# iBOS daily departures',
    '',
    `Date ${result.date} (WIB, ${result.timezone})`,
    '',
    '| Departure (WIB) | Route | Passengers | Capacity |',
    '| --- | --- | ---: | ---: |',
    ...rows,
    '',
    `Total departures **${result.totals.departures}**  `,
    `Total passengers **${result.totals.passengers}**  `,
    `Total capacity **${result.totals.capacity}**`,
    '',
    `[Source report](${result.sourceUrl})`,
    '',
  ].join('\n');
}
