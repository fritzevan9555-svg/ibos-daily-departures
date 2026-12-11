import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readAdminPage } from './ibos-admin.mjs';

const runBrowser = promisify(execFile);
const unknown = Object.freeze({ status: 'unknown', message: 'The outcome is uncertain. Check iBOS manually before retrying.' });
const unavailable = Object.freeze({ status: 'layout', message: 'The iBOS form could not be accessed.' });
const statuses = new Set(['ok', 'access', 'layout', 'not_found', 'field', 'changed', 'invalid', 'unknown']);

function validateInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (Object.keys(input).some((key) => !['phase', 'section', 'operation', 'recordId', 'page', 'fields', 'expectedFingerprint'].includes(key))) return false;
  if (!['list', 'inspect', 'preview', 'commit'].includes(input.phase)) return false;
  if (typeof input.section !== 'string' || !/^\/admin\/(?:[a-z0-9_-]+\/)+$/i.test(input.section) || input.section.length > 256) return false;
  if (input.page !== undefined && (!Number.isSafeInteger(input.page) || input.page < 0 || input.page > 1000000)) return false;
  if (input.phase !== 'list' && !['create', 'edit', 'delete'].includes(input.operation)) return false;
  if (input.phase === 'list' && (input.operation !== undefined || input.recordId !== undefined || input.fields !== undefined || input.expectedFingerprint !== undefined)) return false;
  if (input.operation === 'create' && input.recordId !== undefined) return false;
  if (['edit', 'delete'].includes(input.operation) && (typeof input.recordId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(input.recordId))) return false;
  if (input.expectedFingerprint !== undefined && (typeof input.expectedFingerprint !== 'string' || !input.expectedFingerprint || input.expectedFingerprint.length > 256)) return false;
  if (input.phase === 'commit' && !input.expectedFingerprint) return false;
  if (input.fields !== undefined) {
    if (!Array.isArray(input.fields) || input.fields.length > 100 || (input.operation === 'delete' && input.fields.length)) return false;
    const names = new Set();
    for (const field of input.fields) {
      if (!field || typeof field !== 'object' || Array.isArray(field) || Object.keys(field).some((key) => !['name', 'value'].includes(key)) || typeof field.name !== 'string' || !field.name || field.name.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(field.name) || names.has(field.name)) return false;
      if (/password|passwd|passphrase|passcode|secret|token|csrf|cookie|session|credential|api[ _-]?key|private[ _-]?key|authorization|one.time.code/i.test(field.name)) return false;
      names.add(field.name);
      const validString = (value) => typeof value === 'string' && value.length <= 2000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value);
      if (!(typeof field.value === 'boolean' || validString(field.value) || (Array.isArray(field.value) && field.value.length <= 100 && field.value.every(validString)))) return false;
    }
  }
  return true;
}

// Serialized into the browser process, independent of the DOM adapter.
function checkedUrl(raw, section, operation, recordId, listPage) {
  if (typeof raw !== 'string' || raw.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(raw) || raw.includes('#')) return null;
  const match = /^(https:\/\/ibos\.id)?(\/[^?#]*)(?:\?([^#]*))?$/.exec(raw);
  if (!match || /%/i.test(match[2]) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(match[2])) return null;
  let url;
  try { url = new URL(raw, 'https://ibos.id'); } catch { return null; }
  if (url.origin !== 'https://ibos.id' || url.username || url.password || url.hash) return null;
  const path = operation === 'create' ? `${section}new/` : operation === 'edit' ? `${section}edit/` : section;
  if (url.pathname !== path || match[2] !== path) return null;
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length || keys.some((key) => !['page', 'id', 'url'].includes(key))) return null;
  if (url.searchParams.has('page') && (operation !== 'delete' || !/^(0|[1-9]\d{0,6})$/.test(url.searchParams.get('page')))) return null;
  if (operation === 'edit' ? url.searchParams.get('id') !== recordId : url.searchParams.has('id')) return null;
  if (operation === 'delete' && (url.searchParams.has('url') || (url.searchParams.get('page') ?? null) !== (listPage === undefined ? null : String(listPage)))) return null;
  if (url.searchParams.has('url')) {
    const value = url.searchParams.get('url');
    const pattern = new RegExp('^(?:https://ibos\\.id)?' + section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:\\?page=(?:0|[1-9]\\d{0,6}))?$');
    if (!pattern.test(value)) return null;
  }
  return url.href;
}

function scriptFor(input, formPage, marker) {
  const parameters = JSON.stringify(input);
  const listUrl = `https://ibos.id${input.section}${input.page === undefined ? '' : `?page=${input.page}`}`;
  return `
const input = ${parameters};
const checkUrl = ${checkedUrl.toString()};
const formPage = ${formPage.toString()};
const marker = ${JSON.stringify(marker)};
const listUrl = ${JSON.stringify(listUrl)};
const targetInput = { section: input.section, operation: input.operation, recordId: input.recordId, page: input.page };
let task;
let payload = { status: 'layout' };
let clicked = false;
async function workflow(page) {
  await page.goto('https://ibos.id/admin', { timeout: 12000, waitUntil: 'domcontentloaded' });
  const dashboardUrl = new URL(await page.url());
  if (dashboardUrl.origin !== 'https://ibos.id' || !['/admin', '/admin/'].includes(dashboardUrl.pathname) || dashboardUrl.search || dashboardUrl.hash) return { status: 'access' };
  const admin = await page.evaluate(${readAdminPage.toString()}, null);
  if (admin?.status !== 'ok' || !Array.isArray(admin.sections) || !admin.sections.some((section) => section.path === input.section)) return { status: 'access' };
  await page.goto(listUrl, { timeout: 12000, waitUntil: 'domcontentloaded' });
  if (await page.url() !== listUrl) return { status: 'access' };
  if (input.phase === 'list') return page.evaluate(formPage, { ...input, phase: 'list' });
  const target = await page.evaluate(formPage, { ...targetInput, phase: 'target' });
  if (target?.status !== 'ok') return target;
  const url = checkUrl(target.url, input.section, input.operation, input.recordId, input.page);
  if (!url) return { status: 'access' };
  if (url !== listUrl) await page.goto(url, { timeout: 12000, waitUntil: 'domcontentloaded' });
  if (await page.url() !== url) return { status: 'access' };
  const prepared = await page.evaluate(formPage, input);
  if (input.phase !== 'commit' || prepared?.status !== 'ok') return prepared;
  if (await page.url() !== url) return { status: 'access' };
  await page.evaluate(() => {
    const matches = document.querySelectorAll('[data-ibos-confirmed-submit="yes"]');
    const form = matches.length === 1 && matches[0].form;
    if (!form) throw Error('form');
    window.__ibosConfirmedDocument = true;
    window.__ibosConfirmedInvalid = false;
    document.addEventListener('invalid', (event) => { if (event.target?.form === form) window.__ibosConfirmedInvalid = true; }, true);
  }, null);
  console.log(marker + JSON.stringify({ stage: 'click' }));
  clicked = true;
  const receipt = await page.click('loc=css:[data-ibos-confirmed-submit="yes"]', { label: input.operation === 'delete' ? 'Delete approved iBOS record' : 'Save approved iBOS record' });
  const info = receipt?.dialog ? null : await page.info();
  const dialog = receipt?.dialog || info?.dialog;
  if (!dialog && input.operation === 'delete') throw Error('dialog');
  if (dialog) {
    if (input.operation === 'delete' && dialog.type === 'confirm' && dialog.message === 'Are you sure you want to delete this record?') await page.acceptDialog();
    else { await page.dismissDialog(); throw Error('dialog'); }
  }
  const observedResult = await page.waitForFunction(
    () => window.__ibosConfirmedInvalid || (!window.__ibosConfirmedDocument && document.readyState !== 'loading'),
    undefined, { timeout: 10000 },
  );
  if (observedResult !== true) throw Error('result');
  const observedUrl = await page.url();
  const observed = new URL(observedUrl);
  const resultPage = observed.searchParams.has('page') ? Number(observed.searchParams.get('page')) : undefined;
  const validList = checkUrl(observedUrl, input.section, 'delete', undefined, resultPage);
  const validForm = input.operation !== 'delete' && checkUrl(observedUrl, input.section, input.operation, input.recordId, input.page);
  if (!validList && !validForm) throw Error('result');
  const invalid = observedUrl === url && await page.evaluate(function nativeValidation() {
    return window.__ibosConfirmedDocument === true && window.__ibosConfirmedInvalid === true;
  }, null);
  if (invalid) return { status: 'invalid', message: 'The form did not pass native validation.' };
  const result = await page.evaluate(formPage, { ...targetInput, phase: 'result' });
  return result?.status === 'ok' || result?.status === 'invalid' ? result : ${JSON.stringify(unknown)};
}
try {
  task = await taskSpace(${JSON.stringify(`ibos-form-${randomUUID()}`)});
  payload = await workflow(task.page('p1'));
} catch { payload = clicked ? ${JSON.stringify(unknown)} : { status: 'layout' }; }
finally { if (task) { try { await task.finish({ keep: [] }); } catch { payload = clicked ? ${JSON.stringify(unknown)} : { status: 'layout' }; } } }
console.log(marker + JSON.stringify({ stage: 'result', payload }));
`;
}

export async function runIbosForm(input, { signal, execute = runBrowser } = {}) {
  if (!validateInput(input)) return { status: 'invalid', message: 'Invalid iBOS form input.' };
  try {
    const serialized = JSON.stringify(input);
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > 48000) throw Error('size');
    input = JSON.parse(serialized);
  } catch { return { status: 'invalid', message: 'Invalid iBOS form input.' }; }
  if (!validateInput(input)) return { status: 'invalid', message: 'Invalid iBOS form input.' };
  if (signal?.aborted) return { status: 'invalid', message: 'The request was cancelled.' };
  let formPage;
  try { ({ ibosFormPage: formPage } = await import('./ibos-form-page.mjs')); }
  catch { return unavailable; }
  if (typeof formPage !== 'function') return unavailable;
  if (signal?.aborted) return { status: 'invalid', message: 'The request was cancelled.' };
  const marker = `IBOS_FORM_${randomUUID()} `;
  const args = ['nodejs', '-e', scriptFor(input, formPage, marker)];
  const options = { encoding: 'utf8', shell: false, timeout: 55000, maxBuffer: 2 * 1024 * 1024, signal };
  let output;
  try {
    try { output = await execute('ego-browser', args, options); }
    catch (error) {
      if (error?.code !== 'ENOENT' || process.platform !== 'darwin' || error.stdout || error.stderr || signal?.aborted) throw error;
      output = await execute(join(homedir(), '.local', 'bin', 'ego-browser'), args, options);
    }
  } catch (error) {
    if (error?.code === 'ENOENT' && !error.stdout && !error.stderr && !signal?.aborted) return { status: 'layout', message: 'Ego Browser is required and could not be found.' };
    return input.phase === 'commit' ? unknown : unavailable;
  }
  if (signal?.aborted && input.phase === 'commit') return unknown;
  const lines = [output?.stdout, output?.stderr].filter((value) => typeof value === 'string').join('\n').split(/\r?\n/).filter((line) => line.startsWith(marker));
  let result;
  try {
    const entries = lines.map((line) => JSON.parse(line.slice(marker.length)));
    const results = entries.filter((entry) => entry?.stage === 'result');
    const clicks = entries.filter((entry) => entry?.stage === 'click');
    if (results.length !== 1 || entries.at(-1)?.stage !== 'result' || clicks.length > 1 || (input.phase !== 'commit' && clicks.length) || entries.some((entry) => !['click', 'result'].includes(entry?.stage))) throw Error('receipt');
    result = results[0].payload;
    if (!result || !statuses.has(result.status)) throw Error('status');
    if (input.phase === 'commit' && result.status === 'ok' && clicks.length !== 1) throw Error('receipt');
    if (clicks.length && !['ok', 'invalid', 'unknown'].includes(result.status)) throw Error('receipt');
  } catch { return input.phase === 'commit' ? unknown : unavailable; }
  if (input.phase === 'commit' && result.status === 'unknown') return unknown;
  if (input.phase === 'commit' && result.status === 'ok') return { status: 'ok', message: 'The iBOS action was confirmed.' };
  if (input.phase === 'commit' && result.status === 'invalid') return { status: 'invalid', message: 'The iBOS action was rejected by validation.' };
  return result;
}
