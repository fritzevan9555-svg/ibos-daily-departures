import assert from 'node:assert/strict';
import test from 'node:test';
import { createIbosBulk } from '../src/ibos-bulk.mjs';

const create = { section: '/admin/routes/', operation: 'create', fields: [
  { name: 'label', value: 'South' }, { name: 'active', value: false }, { name: 'days', value: ['Mon', 'Tue'] },
] };
const edit = { section: '/admin/routes/', operation: 'edit', page: 2, recordId: '42', fields: [{ name: 'label', value: 'West' }] };
const remove = { section: '/admin/buses/', operation: 'delete', recordId: '42' };
const batch = { actions: [create, edit, remove], intent: 'Update routes and retire bus' };
const preview = (args) => ({
  status: 'ok', account: 'Dispatcher', title: 'Live form', target: 'Live ' + args.operation,
  changes: args.fields.map(({ name, value }) => ({ label: 'Live ' + name, from: 'old', to: value })),
  fingerprint: 'bound-' + args.operation,
});
const plan = (run, input = batch, signal) => run({ ...input, phase: 'preview' }, { signal });
const write = (run, { fingerprint }, input = batch, signal) =>
  run({ ...input, phase: 'commit', expectedFingerprint: fingerprint }, { signal });
const outcomes = (result) => result.items.map((item) => item.outcome);

test('overlapping approved batches cannot write the same target concurrently', async () => {
  const { promise, resolve } = Promise.withResolvers();
  let submissions = 0;
  const run = createIbosBulk(async args => {
    if (args.phase === 'preview') return preview(args);
    if (++submissions === 1) await promise;
    return { status: 'ok' };
  });
  const first = { actions: [edit], intent: 'First reviewed change' };
  const second = { actions: [edit], intent: 'Second reviewed change' };
  const firstPlan = await plan(run, first);
  const secondPlan = await plan(run, second);
  const pending = write(run, firstPlan, first);
  try {
    assert.deepEqual(outcomes(await write(run, secondPlan, second)), ['not_started']);
    assert.equal(submissions, 1);
  } finally { resolve(); }
  assert.deepEqual(outcomes(await pending), ['success']);
});

test('sequential previews produce one exact snapshot and commits use the original browser bindings', async () => {
  const calls = [];
  const controller = new AbortController();
  let active = false;
  const run = createIbosBulk(async (args, { signal }) => {
    assert.equal(signal, controller.signal);
    assert.equal(active, false);
    active = true;
    await Promise.resolve();
    active = false;
    calls.push(structuredClone(args));
    if (args.phase === 'commit') return { status: 'ok', message: 'private receipt' };
    const result = structuredClone(preview(args));
    if (args.fields.length) args.fields[0].value = 'driver mutation';
    return result;
  });
  const input = structuredClone(batch);
  const pending = plan(run, input, controller.signal);
  input.actions[1].fields[0].value = 'caller mutation';
  const card = await pending;
  assert.equal(card.status, 'ok');
  assert.equal(card.account, 'Dispatcher');
  assert.equal(card.changes.length, 3);
  for (const value of ['Live create', 'Live edit', 'Live delete', 'Live label', 'old', 'West', 'false', 'Mon', 'Tue', '42', '/admin/buses/']) {
    assert.ok(JSON.stringify(card.changes).includes(value), value);
  }
  assert.equal(calls.length, 3);
  card.changes.length = 0;
  const result = await write(run, card, batch, controller.signal);
  assert.equal(result.status, 'ok');
  assert.deepEqual(outcomes(result), ['success', 'success', 'success']);
  assert.doesNotMatch(JSON.stringify(result), /private receipt|bound-/);
  for (const [index, action] of batch.actions.entries()) {
    const canonical = { ...action, fields: action.fields ?? [] };
    assert.deepEqual(calls[index], { ...canonical, phase: 'preview' });
    assert.deepEqual(calls[index + 3], { ...canonical, phase: 'commit', expectedFingerprint: 'bound-' + action.operation });
    assert.equal(result.items[index].recordId, action.recordId);
    assert.equal(result.items[index].section, action.section);
    assert.equal(result.items[index].operation, action.operation);
  }
});

test('strict inputs and duplicate records fail before the first preview', async () => {
  let calls = 0;
  const run = createIbosBulk(async () => { calls++; });
  const invalid = [
    { ...batch, confirmed: true }, { ...batch, intent: ' ' }, { ...batch, intent: 'x'.repeat(241) },
    { ...batch, intent: 'bad\nintent' }, { actions: [create] },
    ...[[], Array(13).fill(create), [edit, { ...edit, page: 3 }], [edit, { ...remove, section: edit.section }],
      [create, { ...create, page: 1, fields: create.fields.toReversed() }],
    ].map((actions) => ({ ...batch, actions })),
    ...[
      { section: 'https://ibos.id/admin/routes/' }, { section: '/admin/login/' }, { section: '/admin/../' },
      { url: 'https://example.org' }, { confirmed: true }, { phase: 'commit' }, { page: -1 }, { page: 1.5 },
      { fields: undefined }, { operation: 'edit' }, { recordId: 'id' }, { operation: 'delete', recordId: '42' }, { fields: [] },
      { fields: [create.fields[0], create.fields[0]] }, { fields: [{ name: 'x', value: true, extra: true }] },
      { fields: [{ name: 'route', value: 'https://example.org' }] },
      ...['password', 'upload_file', 'api_key', 'file', 'attachment', 'confirmed', 'csrf', '  ']
        .map((name) => ({ fields: [{ name, value: 'x' }] })),
    ].map((patch) => ({ ...batch, actions: [{ ...create, ...patch }] })),
  ];
  for (const input of invalid) assert.notEqual((await plan(run, input)).status, 'ok');
  const large = { ...create, fields: [{ name: 'days', value: Array(4).fill('é'.repeat(1800)) }] };
  assert.match(JSON.stringify(await plan(run, { ...batch, actions: [large] })), /split/i);
  assert.equal(calls, 0);
});

test('fail closed on failed, malformed or mixed-account preview and oversized live data', async () => {
  for (const bad of [{ status: 'access' }, { account: 'Other' }, { fingerprint: '' }, { changes: [] },
    { changes: [{ label: 'Live', to: null }] }, { title: ' ' }, { target: '' }, null]) {
    let calls = 0;
    const run = createIbosBulk(async (args) => {
      if (++calls !== 2) return preview(args);
      if (!bad) throw Error('private details');
      return { ...preview(args), ...bad };
    });
    const card = await plan(run);
    assert.notEqual(card.status, 'ok');
    assert.equal(card.fingerprint, undefined);
    assert.doesNotMatch(JSON.stringify(card), /private details/);
    assert.equal(calls, 2);
  }
  const run = createIbosBulk(async (args) => {
    const card = preview(args);
    for (const change of card.changes) change.from = '界'.repeat(1800);
    return card;
  });
  assert.match(JSON.stringify(await plan(run)), /split/i);
});

test('changed input burns a plan, expired plans and concurrent replays cannot commit', async () => {
  let commits = 0;
  const run = createIbosBulk(async (args) => {
    if (args.phase === 'preview') return preview(args);
    commits++;
    await Promise.resolve();
    return { status: 'ok' };
  });
  for (const input of [{ ...batch, actions: batch.actions.toReversed() }, { ...batch, intent: 'Different' }, { ...batch, confirmed: true }]) {
    const card = await plan(run);
    assert.notEqual((await write(run, card, input)).status, 'ok');
    assert.notEqual((await write(run, card)).status, 'ok');
  }
  const old = await plan(run);
  const now = Date.now;
  try {
    Date.now = () => now() + 360000;
    assert.notEqual((await write(run, old)).status, 'ok');
  } finally { Date.now = now; }
  assert.equal(commits, 0);
  const card = await plan(run);
  const results = await Promise.all(Array.from({ length: 25 }, () => write(run, card)));
  assert.equal(results.filter(({ status }) => status === 'ok').length, 1);
  assert.equal(commits, 3);
});

test('only known safe rejections allow continuation, uncertain results stop without retry', async () => {
  for (const [status, overall, expected] of [
    ['invalid', 'partial', ['success', 'rejected', 'success']],
    ...['access', 'changed', 'layout'].map((status) => [status, 'partial', ['success', 'rejected', 'not_started']]),
    ...['unknown', 'throw', 'unexpected', 'account'].map((status) => [status, 'unknown', ['success', 'unknown', 'not_started']]),
  ]) {
    let calls = 0;
    const run = createIbosBulk(async (args) => {
      if (args.phase === 'preview') return preview(args);
      if (++calls !== 2) return { status: 'ok' };
      if (status === 'throw') throw Error('private error');
      if (status === 'account') return { status: 'ok', account: 'Other' };
      return { status };
    });
    const result = await write(run, await plan(run));
    assert.equal(result.status, overall, status);
    assert.deepEqual(outcomes(result), expected);
    assert.equal(calls, expected.includes('not_started') ? 2 : 3);
    assert.doesNotMatch(JSON.stringify(result), /private error/);
  }
});

test('cancellation invalidates pending plans and stops before the next write', async () => {
  const controller = new AbortController();
  let commits = 0;
  const run = createIbosBulk(async (args, { signal }) => {
    if (args.phase === 'preview') return preview(args);
    commits++;
    controller.abort();
    signal.throwIfAborted();
  });
  const pending = new AbortController();
  const card = await plan(run, batch, pending.signal);
  pending.abort();
  assert.notEqual((await write(run, card)).status, 'ok');
  assert.equal(commits, 0);
  const result = await write(run, await plan(run), batch, controller.signal);
  assert.equal(result.status, 'unknown');
  assert.deepEqual(outcomes(result), ['unknown', 'not_started', 'not_started']);
  assert.equal(commits, 1);
});

test('twelve independent creates are allowed, but matching live choices count as a duplicate', async () => {
  const run = createIbosBulk(async (args) => {
    if (args.phase === 'commit') return { status: 'ok' };
    const card = preview(args);
    card.changes[0].to = card.changes[0].to.trim();
    return card;
  });
  const actions = Array.from({ length: 12 }, (_, i) => ({ ...create, fields: [{ name: 'route', value: 'Route ' + i }] }));
  const input = { ...batch, actions };
  const card = await plan(run, input);
  assert.equal(card.changes.length, 12);
  const result = await write(run, card, input);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.items.map(({ index }) => index), actions.map((_, i) => i + 1));
  actions[11].fields[0].value = '  Route 0  ';
  assert.notEqual((await plan(run, input)).status, 'ok');
});

test('abort during preview prevents a plan, and abort after a known receipt preserves that outcome', async () => {
  let calls = 0;
  const controller = new AbortController();
  const run = createIbosBulk(async (args, { signal }) => {
    calls++;
    if (signal) controller.abort();
    return args.phase === 'preview' ? preview(args) : { status: 'ok' };
  });
  assert.notEqual((await plan(run, batch, controller.signal)).status, 'ok');
  assert.equal(calls, 1);
  const stopped = await write(run, await plan(run), batch, controller.signal);
  assert.deepEqual(outcomes(stopped), ['not_started', 'not_started', 'not_started']);
  assert.equal(calls, 4);

  const later = new AbortController();
  const runLater = createIbosBulk(async (args) => {
    if (args.phase === 'preview') return preview(args);
    later.abort();
    return { status: 'ok' };
  });
  const result = await write(runLater, await plan(runLater), batch, later.signal);
  assert.equal(result.status, 'partial');
  assert.deepEqual(outcomes(result), ['success', 'not_started', 'not_started']);
});

test('pending plans are bounded and release capacity on cancellation', async () => {
  let calls = 0;
  const run = createIbosBulk(async (args) => {
    calls++;
    return preview(args);
  });
  const pending = [];
  for (let i = 0; i < 100; i++) {
    const controller = new AbortController();
    pending.push(controller);
    const input = { ...batch, actions: [{ ...remove, recordId: String(i) }] };
    assert.equal((await plan(run, input, controller.signal)).status, 'ok');
  }
  assert.equal((await plan(run)).status, 'busy');
  assert.equal(calls, 100);
  for (const controller of pending) controller.abort();
  assert.equal((await plan(run)).status, 'ok');
});
