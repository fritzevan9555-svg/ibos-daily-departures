import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { validateDate } from './dates.mjs';

const runEgoBrowser = promisify(execFile);
const marker = 'IBOS_ADMIN_JSON ';
const adminUrl = 'https://ibos.id/admin';
const tripUrl = 'https://ibos.id/admin/scheduleview/new/?url=/admin/scheduleview/';
const unavailable = 'iBOS admin access unavailable. Check access and sign in directly in Ego Browser.';

// This callback is serialized into the browser page and must remain self-contained.
export function readAdminPage(_input, doc = document, pageLocation = location) {
  if (pageLocation.origin !== 'https://ibos.id' || !['/admin', '/admin/'].includes(pageLocation.pathname)) {
    return { status: 'access' };
  }
  const sections = [];
  const seen = new Set();
  const links = doc.querySelectorAll('nav a[href], .sidebar a[href], .main-sidebar a[href], .navbar a[href], .sidebar-menu a[href]');
  for (const link of links) {
    if (link.closest('[hidden], [aria-hidden="true"]')) continue;
    const label = (link.textContent || '').replace(/\s+/g, ' ').trim();
    const href = link.getAttribute('href');
    if (!label || label.length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(label) || !href || href.includes('?') || href.includes('#')) continue;
    let url;
    try { url = new URL(href, `https://ibos.id${pageLocation.pathname}`); } catch { continue; }
    if (url.origin !== 'https://ibos.id' || url.search || url.hash ||
        !/^\/admin\/(?:[a-z0-9_-]+\/)+$/i.test(url.pathname) ||
        /(?:^|[\/_-])(?:new|edit|delete|remove|action|create|add|logout|login|signin|signout|account|profile|users?|password|auth|settings)(?:view|s|[\/_-]|$)/i.test(url.pathname) ||
        /\b(?:log\s*out|sign\s*(?:in|out)|account|profile|password|settings|delete|edit|create|add new)\b/i.test(label)) continue;
    const key = `${label}\n${url.pathname}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sections.push({ label, path: url.pathname });
    if (sections.length === 100) break;
  }
  if (!sections.length) return { status: 'access' };
  return { status: 'ok', sections };
}

// This callback is serialized into the browser page and must remain self-contained.
export function prepareTripPage(input, doc = document, pageLocation = location) {
  if (pageLocation.origin !== 'https://ibos.id' || pageLocation.pathname !== '/admin/scheduleview/new/') return { status: 'access' };
  const names = ['date', 'time', 'route', 'crew_rows'];
  if (input.description !== undefined) names.push('description');
  const fields = {};
  for (const name of names) {
    const matches = doc.querySelectorAll(`#${name}`);
    if (matches.length !== 1) return { status: 'layout' };
    const field = matches[0];
    const tag = name === 'route' || name === 'crew_rows' ? 'SELECT' : name === 'description' ? 'TEXTAREA' : 'INPUT';
    if (field.name !== name || field.tagName !== tag || (tag === 'INPUT' && field.type !== 'text') || field.disabled || !field.form || field.form.method.toLowerCase() !== 'post') return { status: 'layout' };
    fields[name] = field;
  }
  if (names.some((name) => fields[name].form !== fields.date.form)) return { status: 'layout' };
  const normalize = (value) => value.replace(/\s+/g, ' ').trim();
  function choose(field, label) {
    const options = Array.from(field.options);
    const matches = options.filter((option) =>
      !option.disabled && !option.hidden && !option.parentElement?.disabled &&
      normalize(option.label || option.textContent || '') === normalize(label));
    if (matches.length !== 1 || !matches[0].value.trim()) return null;
    const { value } = matches[0];
    return options.filter((option) => option.value === value).length === 1 ? value : null;
  }
  const routeValue = choose(fields.route, input.route);
  const crewValue = choose(fields.crew_rows, input.crewRows);
  if (!routeValue || !crewValue) return { status: 'choice' };
  const values = { date: input.date, time: input.time, route: routeValue, crew_rows: crewValue };
  if (input.description !== undefined) values.description = input.description;
  for (const name of names) {
    fields[name].value = values[name];
    fields[name].dispatchEvent(new Event('input', { bubbles: true }));
    fields[name].dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (names.some((name) => {
    const current = doc.querySelectorAll(`#${name}`);
    return current.length !== 1 || current[0] !== fields[name] || fields[name].isConnected === false ||
      fields[name].form !== fields.date.form || fields[name].value !== values[name];
  })) return { status: 'verify' };
  return { status: 'ok' };
}

function scriptFor(kind, input) {
  const pageFunction = kind === 'admin' ? readAdminPage : prepareTripPage;
  const url = kind === 'admin' ? adminUrl : tripUrl;
  return `
const task = await taskSpace(${JSON.stringify(`ibos-${kind}-${randomUUID()}`)});
let payload;
let handedOff = false;
try {
  const page = task.page('p1');
  let deadline;
  try {
    await Promise.race([page.goto(${JSON.stringify(url)}), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('timeout')), 25000); })]);
  } finally { clearTimeout(deadline); }
  payload = await page.evaluate(${pageFunction.toString()}, ${JSON.stringify(input)});
  if (${kind === 'trip'} && payload?.status === 'ok') {
    await task.handOff();
    handedOff = true;
  }
} catch { payload = { status: 'browser' }; }
finally { if (!handedOff) await task.finish({ keep: [] }); }
console.log(${JSON.stringify(marker)} + JSON.stringify(payload));
`;
}

async function run(kind, input, execute) {
  let output;
  const args = ['nodejs', '-e', scriptFor(kind, input)];
  const options = { encoding: 'utf8', shell: false, timeout: 55_000, maxBuffer: 2 * 1024 * 1024 };
  try {
    try { output = await execute('ego-browser', args, options); }
    catch (error) {
      if (error?.code !== 'ENOENT' || process.platform !== 'darwin') throw error;
      output = await execute(join(homedir(), '.local', 'bin', 'ego-browser'), args, options);
    }
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('Ego Browser is required. Install it and make ego-browser available on PATH.');
    throw new Error(unavailable);
  }
  const lines = [output.stdout, output.stderr].join('\n').split(/\r?\n/).filter((line) => line.startsWith(marker));
  if (lines.length !== 1) throw new Error(unavailable);
  let payload;
  try { payload = JSON.parse(lines[0].slice(marker.length)); } catch { throw new Error(unavailable); }
  if (payload?.status !== 'ok') {
    if (payload?.status === 'access') throw new Error('iBOS admin access denied. Check your access and sign in directly in Ego Browser.');
    if (payload?.status === 'choice') throw new Error('Route or crew choice is unavailable or ambiguous in the current form.');
    if (payload?.status === 'verify') throw new Error('The draft fields could not be verified. No draft was handed off.');
    throw new Error(unavailable);
  }
  return payload;
}

export async function listIbosAdminSections(execute = runEgoBrowser) {
  const payload = await run('admin', null, execute);
  if (!Array.isArray(payload.sections) || !payload.sections.length || payload.sections.length > 100) throw new Error(unavailable);
  const sections = payload.sections.map((section) => {
    if (typeof section?.label !== 'string' || !section.label || section.label.length > 100 ||
        typeof section.path !== 'string' || !/^\/admin\/(?:[a-z0-9_-]+\/)+$/i.test(section.path)) throw new Error(unavailable);
    return { label: section.label, path: section.path };
  });
  return { sections, note: 'Visible sections do not establish permission to make changes.' };
}

export async function prepareIbosTrip(input, execute = runEgoBrowser) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !['date', 'time', 'route', 'crewRows', 'description'].includes(key))) throw new Error('Invalid trip details.');
  validateDate(input.date);
  if (typeof input.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(input.time)) throw new Error('Time must be in 24-hour HH:mm or HH:mm:ss format.');
  for (const value of [input.route, input.crewRows]) {
    if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) throw new Error('Route and crew must be nonempty option labels.');
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 2000)) throw new Error('Description must be at most 2000 characters.');
  const details = { date: input.date, time: input.time.length === 5 ? `${input.time}:00` : input.time, route: input.route.replace(/\s+/g, ' ').trim(), crewRows: input.crewRows.replace(/\s+/g, ' ').trim() };
  if (input.description !== undefined) details.description = input.description;
  await run('trip', details, execute);
  return { date: details.date, time: details.time, route: details.route, crew: 'Selected', message: 'Draft prepared. Review all fields and use Save in Ego Browser to create the trip.' };
}
