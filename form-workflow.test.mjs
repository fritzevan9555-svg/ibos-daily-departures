import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

const stub = 'data:text/javascript,' + encodeURIComponent('export async function ibosFormPage(input) { return input; }');
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === './ibos-form-page.mjs') return { url: stub, shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { runIbosForm } = await import('../src/ibos-form-workflow.mjs');
const section = '/admin/scheduleview/';
const base = { section, phase: 'preview', operation: 'edit', recordId: '42', fields: [{ name: 'route', value: 'West' }] };

function browser({ target, result, commit, dialog, infoDialog, failAt, dashboard = true, redirect, adminFunction = false, nativeInvalid = false } = {}) {
  const events = [];
  let current;
  let clicks = 0;
  const execute = async (command, args, options) => {
    assert.equal(command, 'ego-browser');
    assert.deepEqual(args.slice(0, 2), ['nodejs', '-e']);
    assert.equal(options.shell, false);
    assert.ok(options.timeout <= 55000 && options.maxBuffer <= 2 * 1024 * 1024);
    const lines = [];
    const page = {
      async goto(url) { events.push(['goto', url]); current = redirect && url.includes(redirect.match) ? redirect.to : url; if (failAt === 'goto') throw Error('private'); },
      async evaluate(fn, input) {
        events.push(['evaluate', input?.phase ?? 'admin']);
        if (fn.name === 'readAdminPage' && adminFunction) return fn(null, { querySelectorAll: () => [{ textContent: 'Schedule', getAttribute: () => section, closest: () => null }] }, { origin: 'https://ibos.id', pathname: '/admin' });
        if (fn.name === 'readAdminPage') return dashboard ? { status: 'ok', sections: [{ path: section, label: 'Schedule' }] } : { status: 'access' };
        if (fn.name === 'nativeValidation') return nativeInvalid;
        if (!input) return undefined;
        if (input.phase === 'target') return { status: 'ok', url: target ?? `https://ibos.id${section}edit/?id=42&url=%2Fadmin%2Fscheduleview%2F` };
        if (input.phase === 'commit') return commit ?? { status: 'ok' };
        if (input.phase === 'result') return result ?? { status: 'ok', message: 'Saved' };
        return { status: 'ok', phase: input.phase, fingerprint: 'abc', rows: [] };
      },
      async click(selector, options) { clicks++; events.push(['click', selector, options.label]); if (failAt === 'click') throw Error('private'); return { dialog }; },
      async info() { return { dialog: infoDialog }; },
      async acceptDialog() { events.push(['accept']); if (failAt === 'dialog') throw Error('private'); },
      async dismissDialog() { events.push(['dismiss']); if (failAt === 'dismiss') throw Error('private'); },
      async waitForFunction(predicate) {
        events.push(['wait']);
        if (failAt === 'wait') throw Error('private');
        const oldWindow = globalThis.window;
        const oldDocument = globalThis.document;
        try {
          globalThis.document = { readyState: 'complete' };
          globalThis.window = { __ibosConfirmedDocument: true, __ibosConfirmedInvalid: false };
          assert.equal(predicate(), false);
          globalThis.window = { __ibosConfirmedDocument: true, __ibosConfirmedInvalid: true };
          assert.equal(predicate(), true);
          globalThis.window = {};
          globalThis.document.readyState = 'loading';
          assert.equal(predicate(), false);
          globalThis.document.readyState = 'complete';
          assert.equal(predicate(), true);
        } finally { globalThis.window = oldWindow; globalThis.document = oldDocument; }
        return true;
      },
      async url() { return current; },
    };
    const taskSpace = async (label) => { events.push(['space', label]); return { page: (id) => { assert.equal(id, 'p1'); return page; }, finish: async (options) => events.push(['finish', options]) }; };
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction('taskSpace', 'console', args[2])(taskSpace, { log: (line) => lines.push(line) });
    return { stdout: lines.join('\n'), stderr: '' };
  };
  return { execute, events, get clicks() { return clicks; } };
}

test('preview validates dashboard and visible edit target before evaluation', async () => {
  const b = browser();
  const output = await runIbosForm(base, { execute: b.execute });
  assert.equal(output.status, 'ok');
  assert.deepEqual(b.events.filter(([type]) => type === 'goto').map(([, url]) => url), [
    'https://ibos.id/admin', `https://ibos.id${section}`, `https://ibos.id${section}edit/?id=42&url=%2Fadmin%2Fscheduleview%2F`,
  ]);
  assert.equal(b.clicks, 0);
  assert.deepEqual(b.events.at(-1), ['finish', { keep: [] }]);
});

test('malformed input never executes browser', async () => {
  let calls = 0;
  const execute = async () => { calls++; };
  for (const input of [
    { ...base, section: 'https://evil.test/admin/x/' }, { ...base, page: -1 }, { ...base, page: 1.2 },
    { ...base, fields: [{ name: 'x', value: 'x' }, { name: 'x', value: 'y' }] },
    { ...base, operation: 'edit', recordId: '' }, { ...base, arbitrary: 'code' },
  ]) assert.notEqual((await runIbosForm(input, { execute })).status, 'ok');
  assert.equal(calls, 0);
});

test('rejects foreign, wrong-record, unexpected-path and unsafe return targets', async () => {
  for (const target of [
    'https://evil.test/admin/scheduleview/edit/?id=42',
    `https://ibos.id${section}edit/?id=43`, `https://ibos.id${section}delete/?id=42`,
    `https://ibos.id${section}edit/?id=42&url=https://evil.test/`,
    `https://ibos.id${section}edit/?id=42&id=42`, `https://ibos.id${section}edit/?id=42&evil=1`,
  ]) {
    const b = browser({ target });
    assert.notEqual((await runIbosForm(base, { execute: b.execute })).status, 'ok');
    assert.equal(b.clicks, 0);
    assert.equal(b.events.filter(([event]) => event === 'goto').length, 2);
  }
});

test('commit clicks once and requires post-observation', async () => {
  const b = browser();
  assert.equal((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: b.execute })).status, 'ok');
  assert.equal(b.clicks, 1);
  assert.ok(b.events.some(([kind]) => kind === 'wait'));
  assert.ok(b.events.some(([kind, phase]) => kind === 'evaluate' && phase === 'result'));
  const failed = browser({ failAt: 'wait' });
  const outcome = await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: failed.execute });
  assert.equal(outcome.status, 'unknown');
  assert.match(outcome.message, /check.*before retry/i);
  assert.equal(failed.clicks, 1);
});

test('delete accepts only the exact native confirmation and stays on list', async () => {
  const input = { ...base, phase: 'commit', operation: 'delete', fields: [], expectedFingerprint: 'abc' };
  const b = browser({ target: `https://ibos.id${section}`, dialog: { type: 'confirm', message: 'Are you sure you want to delete this record?' } });
  assert.equal((await runIbosForm(input, { execute: b.execute })).status, 'ok');
  assert.ok(b.events.some(([kind]) => kind === 'accept'));
  assert.equal(b.events.filter(([kind]) => kind === 'goto').length, 2);
  const bad = browser({ target: `https://ibos.id${section}`, dialog: { type: 'confirm', message: 'Other' } });
  assert.notEqual((await runIbosForm(input, { execute: bad.execute })).status, 'ok');
  assert.ok(bad.events.some(([kind]) => kind === 'dismiss'));
});

test('a missing or truncated commit process receipt is uncertain', async () => {
  for (const execute of [async () => ({ stdout: '', stderr: '' }), async () => { throw Object.assign(new Error('private'), { code: 'ABORT_ERR' }); }]) {
    const outcome = await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute });
    assert.equal(outcome.status, 'unknown');
    assert.match(outcome.message, /check.*before retry/i);
  }
});

test('list validates the dashboard and preserves the requested zero-based page', async () => {
  for (const page of [undefined, 0, 3]) {
    const b = browser({ adminFunction: true });
    const input = { phase: 'list', section, ...(page === undefined ? {} : { page }) };
    assert.equal((await runIbosForm(input, { execute: b.execute })).status, 'ok');
    assert.equal(b.events.filter(([kind]) => kind === 'goto').at(-1)[1], `https://ibos.id${section}${page === undefined ? '' : `?page=${page}`}`);
  }
  const b = browser({ dashboard: false });
  assert.equal((await runIbosForm({ phase: 'list', section }, { execute: b.execute })).status, 'access');
  assert.equal(b.events.filter(([kind]) => kind === 'goto').length, 1);
});

test('pre-click rejection, redirects, and changed approval never click', async () => {
  for (const options of [
    { commit: { status: 'changed' } }, { commit: { status: 'field' } },
    { redirect: { match: '/edit/', to: 'https://ibos.id/login' } },
    { redirect: { match: section, to: 'https://evil.test/' } },
  ]) {
    const b = browser(options);
    assert.notEqual((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: b.execute })).status, 'ok');
    assert.equal(b.clicks, 0);
  }
});

test('only post-click observed success or native validation is reported as known', async () => {
  for (const status of ['access', 'unknown', 'layout']) {
    const b = browser({ result: { status } });
    assert.equal((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: b.execute })).status, 'unknown');
  }
  const b = browser({ result: { status: 'invalid', message: 'Required' } });
  assert.equal((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: b.execute })).status, 'invalid');
  const native = browser({ nativeInvalid: true });
  assert.equal((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: native.execute })).status, 'invalid');
  assert.equal(native.clicks, 1);
  assert.ok(!native.events.some(([kind, phase]) => kind === 'evaluate' && phase === 'result'));
});

test('dialog info fallback and dialog failures preserve uncertainty', async () => {
  const input = { ...base, phase: 'commit', operation: 'delete', fields: [], expectedFingerprint: 'abc' };
  const target = `https://ibos.id${section}`;
  const infoDialog = { type: 'confirm', message: 'Are you sure you want to delete this record?' };
  const b = browser({ target, infoDialog });
  assert.equal((await runIbosForm(input, { execute: b.execute })).status, 'ok');
  assert.ok(b.events.some(([kind]) => kind === 'accept'));
  for (const options of [{ target, infoDialog, failAt: 'dialog' }, { target, dialog: { type: 'alert', message: 'secret' }, failAt: 'dismiss' }, { target, failAt: 'click' }]) {
    const fake = browser(options);
    const outcome = await runIbosForm(input, { execute: fake.execute });
    assert.equal(outcome.status, 'unknown');
    assert.doesNotMatch(JSON.stringify(outcome), /secret|private/);
  }
});

test('aborted signals propagate and late aborted commits remain uncertain', async () => {
  const controller = new AbortController();
  const b = browser();
  const execute = async (...args) => {
    assert.equal(args[2].signal, controller.signal);
    const output = await b.execute(...args);
    controller.abort();
    return output;
  };
  const outcome = await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute, signal: controller.signal });
  assert.equal(outcome.status, 'unknown');
  assert.equal(b.clicks, 1);
  let called = false;
  assert.equal((await runIbosForm(base, { signal: controller.signal, execute: async () => { called = true; } })).status, 'invalid');
  assert.equal(called, false);
});

test('untrusted field content remains JSON data in the generated program', async () => {
  const b = browser();
  const value = `'); globalThis.injected = true; //`;
  delete globalThis.injected;
  const result = await runIbosForm({ ...base, fields: [{ name: 'notes', value }] }, { execute: b.execute });
  assert.equal(result.status, 'ok');
  assert.equal(globalThis.injected, undefined);
});

test('input is snapshotted before asynchronous work and excessive input is rejected', async () => {
  const b = browser();
  const input = { ...base, fields: [{ name: 'route', value: 'West' }] };
  const pending = runIbosForm(input, { execute: b.execute });
  input.section = '/admin/other/';
  input.fields[0].value = 'Changed';
  assert.equal((await pending).status, 'ok');
  assert.ok(b.events.some(([kind, url]) => kind === 'goto' && url === `https://ibos.id${section}`));
  let called = false;
  const fields = Array.from({ length: 30 }, (_, index) => ({ name: `field${index}`, value: 'x'.repeat(2000) }));
  assert.equal((await runIbosForm({ ...base, fields }, { execute: async () => { called = true; } })).status, 'invalid');
  assert.equal(called, false);
});

test('missing browser executable is reported as a pre-execution failure', async () => {
  const outcome = await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, {
    execute: async () => { throw Object.assign(new Error('private'), { code: 'ENOENT' }); },
  });
  assert.equal(outcome.status, 'layout');
  assert.match(outcome.message, /Ego Browser/);
});

test('create inspect follows the exact discovered create link', async () => {
  const target = `https://ibos.id${section}new/?url=%2Fadmin%2Fscheduleview%2F`;
  const b = browser({ target });
  const outcome = await runIbosForm({ phase: 'inspect', section, operation: 'create' }, { execute: b.execute });
  assert.equal(outcome.status, 'ok');
  assert.equal(b.events.filter(([kind]) => kind === 'goto').at(-1)[1], target);
  assert.ok(b.events.some(([kind, phase]) => kind === 'evaluate' && phase === 'inspect'));
  assert.equal(b.clicks, 0);
});

test('save and delete issue the exact native selector and labels', async () => {
  const save = browser();
  assert.equal((await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute: save.execute })).status, 'ok');
  assert.deepEqual(save.events.filter(([kind]) => kind === 'click'), [
    ['click', 'loc=css:[data-ibos-confirmed-submit="yes"]', 'Save approved iBOS record'],
  ]);
  const deletion = browser({ target: `https://ibos.id${section}`, dialog: { type: 'confirm', message: 'Are you sure you want to delete this record?' } });
  assert.equal((await runIbosForm({ ...base, phase: 'commit', operation: 'delete', fields: [], expectedFingerprint: 'abc' }, { execute: deletion.execute })).status, 'ok');
  assert.deepEqual(deletion.events.filter(([kind]) => kind === 'click'), [
    ['click', 'loc=css:[data-ibos-confirmed-submit="yes"]', 'Delete approved iBOS record'],
  ]);
});

test('missing click stage and duplicate or truncated terminal receipts remain uncertain', async () => {
  for (const mutate of [
    (lines) => lines.filter((line) => !line.includes('"stage":"click"')),
    (lines) => [...lines, lines.at(-1)],
    (lines) => [...lines.slice(0, -1), lines.at(-1).slice(0, -2)],
  ]) {
    const b = browser();
    const execute = async (...args) => {
      const output = await b.execute(...args);
      return { ...output, stdout: mutate(output.stdout.split('\n')).join('\n') };
    };
    const result = await runIbosForm({ ...base, phase: 'commit', expectedFingerprint: 'abc' }, { execute });
    assert.equal(b.clicks, 1);
    assert.equal(result.status, 'unknown');
    assert.match(result.message, /check.*before retry/i);
  }
});
