import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Exercise the actual CLI script while keeping the separately tested DOM adapter offline.
const stub = 'data:text/javascript,' + encodeURIComponent(
  'export async function ibosWorkspacePage(input, doc = document, loc = location) { return doc.read(input, loc); }');
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './ibos-workspace-page.mjs') return { url: stub, shortCircuit: true };
  return next(specifier, context);
} });
const { createIbosWorkspace } = await import('../src/ibos-workspace.mjs');
hooks.deregister();

const revision = 'a'.repeat(64);
const fingerprint = 'b'.repeat(64);
const action = { phase: 'preview', revision, operation: 'click', controlId: 'c1', intent: 'Review the route' };
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

function browser() {
  const spaces = new Map();
  const b = {
    calls: [], events: [], actions: [], spaces, account: '  Ada   Smith ', revision, fingerprint,
    async execute(command, args, options) {
      b.calls.push({ command, args, options });
      await b.pause;
      const lines = ['unrelated browser output'];
      const taskSpace = async (key) => {
        b.events.push(['space', key]);
        if (typeof key === 'number') return spaces.get(key);
        const id = 50 + spaces.size;
        let counter = 1;
        function makePage(label) {
          const page = {
            label,
            async goto(url) {
              b.events.push(['goto', label, url]);
              page.href = b.redirect || url;
            },
            async url() { return page.href; },
            async info() { return { dialog: b.dialog }; },
            async close() { b.events.push(['close', label]); },
            async evaluate(fn, input) {
              if (!input?.phase) {
                b.events.push(['checked', input]);
                return b.checked;
              }
              b.events.push([input.phase, label, input]);
              return fn(input, { read(data, loc) {
                if (data.phase === 'identity') return { status: 'ok', account: b.account };
                const common = { status: 'ok', path: loc.pathname, title: 'Routes', account: b.visibleAccount };
                if (data.phase === 'inspect') return { ...common, revision: b.revision, text: 'Routes', controls: [{ id: 'c1', label: 'Details', kind: 'button' }] };
                if (data.revision !== b.revision) return { status: 'changed' };
                if (data.phase === 'preview') return { ...common, target: 'Details', changes: [{ label: 'Details', to: data.value ?? data.operation }], fingerprint: b.fingerprint };
                if (data.phase !== 'mark' || data.expectedFingerprint !== b.fingerprint) return { status: 'changed' };
                if (b.afterMark) page.href = b.afterMark;
                return { status: b.markStatus ?? 'ok', kind: data.operation === 'check' ? 'checkbox' : 'button', label: 'Details' };
              } }, new URL(page.href));
            },
          };
          for (const name of ['click', 'fill', 'selectOption', 'press', 'acceptDialog', 'dismissDialog']) {
            page[name] = async (...args) => {
              b.actions.push([name, ...args]);
              if (b.failAction) throw Error('private browser detail');
              if (b.afterAction) page.href = b.afterAction;
              b.dialog = b.nextDialog;
              if (!b.noReceipt) return { dialog: b.infoOnly ? undefined : b.dialog, popups: b.popups };
            };
          }
          return page;
        }
        const p1 = makePage('p1');
        const task = {
          spaceId: b.badId ?? id, name: key, p1,
          page(label) { assert.equal(label, 'p1'); return p1; },
          async newPage() { return makePage('p' + ++counter); },
          async finish(keep) { b.events.push(['finish', id, keep]); },
          async handOff() { b.events.push(['handoff', id]); if (b.failHandoff) throw Error('private'); },
        };
        spaces.set(id, task);
        return task;
      };
      await new AsyncFunction('taskSpace', 'console', args[2])(taskSpace, { log: line => lines.push(line) });
      if (b.failCli) throw Error('private browser detail');
      b.abort?.abort();
      if (b.incomplete) lines[1] = lines[1].split('{')[0] + '{"status":"ok"}';
      if (b.duplicate) lines.push(lines.at(-1));
      return { stdout: b.truncated ? 'private' : lines.join('\n'), stderr: 'private browser detail' };
    },
  };
  b.run = createIbosWorkspace({ execute: b.execute });
  b.open = async (entry) => {
    const view = await b.run({ phase: 'open', entry });
    assert.equal(view.status, 'ok');
    b.workspaceId = view.workspaceId;
    return view;
  };
  b.request = (input, options) => b.run({ workspaceId: b.workspaceId, ...input }, options);
  b.prepare = async (input = action) => {
    const preview = await b.request(input);
    assert.equal(preview.status, 'ok');
    return { ...input, phase: 'commit', expectedFingerprint: preview.fingerprint };
  };
  return b;
}

test('open and reattach by numeric space ID, scope cleanup and forget successful handoffs', async () => {
  const b = browser();
  const admin = await b.open();
  const dashboard = await b.open('dashboard');
  assert.match(admin.workspaceId, /^[a-f0-9]{32}$/);
  assert.notEqual(admin.workspaceId, dashboard.workspaceId);
  assert.equal(admin.account, 'Ada Smith');
  assert.equal(admin.revision, revision);
  assert.equal(admin.controls[0].id, 'c1');
  assert.equal('spaceId' in admin, false);
  assert.deepEqual(b.events.filter(([event]) => event === 'goto').map(e => e[2]), ['https://ibos.id/admin', 'https://ibos.id/']);
  const [a, d] = b.events.filter(([event]) => event === 'space');
  assert.equal(typeof a[1], 'string');
  assert.notEqual(a[1], d[1]);
  const signal = new AbortController().signal;
  assert.equal((await b.request({ phase: 'inspect' }, { signal })).status, 'ok');
  const { command, args, options } = b.calls.at(-1);
  assert.equal(command, 'ego-browser');
  assert.deepEqual(args.slice(0, 2), ['nodejs', '-e']);
  assert.equal(options.signal, signal);
  assert.equal(options.shell, false);
  assert.ok(options.timeout > 0 && options.timeout <= 55000 && options.maxBuffer <= 2 * 1024 * 1024);
  assert.ok(b.events.some(([event, id]) => event === 'space' && id === 51));
  assert.equal((await b.request({ phase: 'close', workspaceId: admin.workspaceId })).status, 'ok');
  assert.deepEqual(b.events.at(-1), ['finish', 50, { keep: [] }]);
  b.failHandoff = true;
  assert.notEqual((await b.request({ phase: 'handoff' })).status, 'ok');
  b.failHandoff = false;
  assert.equal((await b.request({ phase: 'handoff' })).status, 'ok');
  assert.deepEqual(b.events.at(-1), ['handoff', 51]);
  const count = b.calls.length;
  for (const { workspaceId } of [admin, dashboard]) assert.notEqual((await b.request({ phase: 'inspect', workspaceId })).status, 'ok');
  assert.equal(b.calls.length, count);
});

test('rejects invalid arguments and cancellation before invoking Ego', async () => {
  const b = browser();
  await b.open();
  for (const extra of [
    { phase: 'open', entry: 'https://ibos.id/' }, { phase: 'inspect', workspaceId: 50 },
    { selector: '#save' }, { url: 'https://ibos.id/admin' }, { js: 'alert()' }, { operation: 'post' },
    { operation: 'press', value: 'Control+V' }, { operation: 'check', value: 'true' }, { value: 'yes' },
    { controlId: 'button' }, { intent: ' ' }, { intent: 'x'.repeat(1000) }, { phase: 'commit' },
  ]) assert.notEqual((await b.request({ ...action, ...extra })).status, 'ok');
  assert.notEqual((await b.request(action, { signal: AbortSignal.abort() })).status, 'ok');
  assert.equal(b.calls.length, 1);
});

test('preview is inert and one approved native action uses only a new random DOM marker', async () => {
  const markers = new Set();
  for (const [operation, value, method, arg] of [
    ['click', undefined, 'click'], ['fill', "'\n${x}; throw Error('injected')", 'fill', "'\n${x}; throw Error('injected')"],
    ['select', 'West', 'selectOption', { label: 'West' }], ['press', 'Enter', 'press', 'Enter'], ['check', true, 'click'],
  ]) {
    const b = browser();
    b.checked = false;
    await b.open();
    const commit = await b.prepare({ ...action, operation, value });
    assert.notEqual(commit.expectedFingerprint, fingerprint);
    assert.equal(b.actions.length, 0);
    assert.equal(b.events.some(([kind]) => kind === 'mark'), false);
    const result = await b.request(commit);
    assert.equal(result.status, 'ok');
    assert.match(result.message, /inspect/i);
    assert.equal(b.actions.length, 1);
    const marker = b.events.find(([kind]) => kind === 'mark')[2].marker;
    assert.match(marker, /^[0-9a-f]{32}$/);
    markers.add(marker);
    assert.equal(b.actions[0][0], method);
    assert.equal(b.actions[0][1], 'loc=css:[data-ibos-workspace-control="' + marker + '"]');
    if (arg) assert.deepEqual(b.actions[0][2], arg);
    assert.deepEqual(b.events.filter(([kind]) => kind === 'identity').map(e => e[1]), ['p1', 'p2', 'p3']);
    assert.equal(b.events.filter(([kind]) => kind === 'close').length, 2);
    assert.notEqual((await b.request(commit)).status, 'ok');
    assert.equal(b.actions.length, 1);
  }
  assert.equal(markers.size, 5);
  const b = browser();
  await b.open();
  b.checked = true;
  await b.request(await b.prepare({ ...action, operation: 'check', value: true }));
  assert.equal(b.actions.length, 0);
});

test('stale account, page, control, intent, task or approval cannot dispatch', async () => {
  for (const mutate of [
    b => { b.account = 'Other'; }, b => { b.account = '  '; }, b => { b.visibleAccount = 'Other'; },
    b => { b.revision = 'd'.repeat(64); }, b => { b.fingerprint = 'e'.repeat(64); },
    b => { b.markStatus = 'changed'; }, b => { b.spaces.get(50).spaceId = 51; },
    b => { b.spaces.get(50).name = 'another task'; },
    b => { b.spaces.get(50).p1.href += '?record=42'; }, b => { b.afterMark = 'https://other.test/'; },
    b => { b.redirect = 'https://ibos.id/login'; }, (_, c) => { c.intent = 'Another action'; },
    (_, c) => { c.controlId = 'c2'; }, (_, c) => { c.expectedFingerprint = fingerprint; },
  ]) {
    const b = browser();
    await b.open();
    const commit = await b.prepare();
    mutate(b, commit);
    assert.notEqual((await b.request(commit)).status, 'ok', String(mutate));
    assert.equal(b.actions.length, 0);
  }
  const b = browser();
  await b.open();
  const commit = await b.prepare();
  await b.open();
  assert.notEqual((await b.request(commit)).status, 'ok');
  b.account = 'Swapped';
  for (const request of [action, { phase: 'inspect' }]) assert.notEqual((await b.request(request)).status, 'ok');
  assert.equal(b.actions.length, 0);
});

test('redirects and expired sessions stop before DOM access, including after an action', async () => {
  for (const redirect of ['https://evil.test/', 'http://ibos.id/admin', 'https://a@ibos.id/admin', 'https://ibos.id/login', 'https://ibos.id/']) {
    const b = browser();
    b.redirect = redirect;
    assert.notEqual((await b.run({ phase: 'open' })).status, 'ok');
    assert.equal(b.events.some(([kind]) => kind === 'identity'), false);
    assert.deepEqual(b.events.at(-1), ['finish', 50, { keep: [] }]);
  }
  const b = browser();
  await b.open();
  b.afterAction = 'https://outside.test/';
  const result = await b.request(await b.prepare());
  assert.match(result.message, /hand.?off|hand over/i);
  const count = b.events.length;
  assert.notEqual((await b.request({ phase: 'inspect' })).status, 'ok');
  assert.ok(b.events.slice(count).every(([kind]) => kind === 'space'));
  assert.equal((await b.request({ phase: 'close' })).status, 'ok');
});

test('alerts and confirms need separate approval of the exact dialog without touching the blocked DOM', async () => {
  for (const [type, operation, method] of [['confirm', 'accept_dialog', 'acceptDialog'], ['alert', 'dismiss_dialog', 'dismissDialog']]) {
    const b = browser();
    await b.open();
    b.infoOnly = type === 'alert';
    b.nextDialog = { type, message: 'Continue?' };
    const clicked = await b.request(await b.prepare());
    assert.match(clicked.message, /dialog/i);
    assert.equal(b.actions.length, 1);
    const view = await b.request({ phase: 'inspect' });
    assert.deepEqual(view.dialog, b.nextDialog);
    const request = { phase: 'preview', operation, revision: view.revision, intent: 'Answer the dialog' };
    const commit = await b.prepare(request);
    b.dialog = { type, message: 'Continue? ' };
    assert.notEqual((await b.request(commit)).status, 'ok');
    assert.equal(b.actions.length, 1);
    b.dialog = b.nextDialog;
    b.nextDialog = undefined;
    assert.equal((await b.request(await b.prepare(request))).status, 'ok');
    assert.deepEqual(b.actions[1], [method]);
    assert.equal(b.events.filter(([kind]) => kind === 'inspect').length, 1);
  }
  const b = browser();
  await b.open();
  b.dialog = { type: 'prompt', message: 'Enter code' };
  assert.equal((await b.request({ phase: 'inspect' })).status, 'handoff');
  assert.equal(b.actions.length, 0);
});

test('missing, ambiguous or failed commit receipts are uncertain and never replayed', async () => {
  for (const failure of ['truncated', 'duplicate', 'failCli', 'failAction', 'noReceipt', 'incomplete', 'abort']) {
    const b = browser();
    await b.open();
    const commit = await b.prepare();
    b[failure] = failure === 'abort' ? new AbortController() : true;
    const result = await b.request(commit, { signal: b.abort?.signal });
    assert.equal(result.status, 'unknown', failure);
    assert.doesNotMatch(JSON.stringify(result), /private/);
    await b.request(commit);
    assert.equal(b.actions.length, 1);
  }
});

test('a pending approval survives inspection but a delayed redirect or popup requires handoff', async () => {
  const b = browser();
  await b.open();
  const commit = await b.prepare();
  assert.equal((await b.request({ phase: 'inspect' })).status, 'ok');
  b.popups = [{ label: 'p4', targetId: 'unused' }];
  assert.match((await b.request(commit)).message, /hand off/i);
  assert.equal(b.actions.length, 1);
  assert.equal((await b.request({ phase: 'inspect' })).status, 'handoff');
  await b.open();
  b.spaces.get(51).p1.href = 'https://outside.test/path';
  const before = b.events.length;
  assert.equal((await b.request({ phase: 'inspect' })).status, 'handoff');
  assert.deepEqual(b.events.slice(before), [['space', 51]]);
});

test('failed opens never consume capacity or return browser diagnostics', async () => {
  const b = browser();
  for (const badId of [0, -1, 2.4, '123', false, Number.MAX_SAFE_INTEGER + 1]) {
    b.badId = badId;
    const result = await b.run({ phase: 'open' });
    assert.notEqual(result.status, 'ok');
    assert.doesNotMatch(JSON.stringify(result), /private|unrelated/);
  }
  b.badId = undefined;
  await b.open();
  assert.equal(b.events.filter(([kind]) => kind === 'goto').length, 1);
});

test('busy workspaces reject concurrent calls, capacity is bounded and reusable', async () => {
  const b = browser();
  const first = await b.open();
  let release;
  b.pause = new Promise(resolve => { release = resolve; });
  const pending = b.request({ phase: 'inspect' });
  assert.notEqual((await b.request({ phase: 'close' })).status, 'ok');
  release();
  assert.equal((await pending).status, 'ok');
  const results = await Promise.all(Array.from({ length: 7 }, () => b.run({ phase: 'open' })));
  assert.ok(b.spaces.size >= 4 && b.spaces.size <= 6);
  assert.equal(results.filter(r => r.status === 'ok').length, b.spaces.size - 1);
  await b.request({ phase: 'close', workspaceId: first.workspaceId });
  await b.open();
});
