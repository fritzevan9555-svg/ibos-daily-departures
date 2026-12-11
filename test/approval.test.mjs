import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createLiveMcp } from '../src/live-mcp.mjs';

const input = { section: '/admin/scheduleview/', operation: 'create', fields: [{ name: 'route', value: 'North' }] };
const preview = { status: 'ok', account: 'Dispatcher', title: 'Schedule', target: 'New trip', changes: [{ label: 'Route', to: 'North' }], fingerprint: 'account-and-form-v1' };

async function setup({ revision = '2025-11-25', elicitation = true, response = { action: 'accept', content: { confirmed: true } }, runner } = {}) {
  const calls = [];
  const run = runner ?? (async (args, options) => {
    calls.push({ args, signal: options?.signal });
    if (args.phase === 'preview') {
      const changes = args.fields.map(({ name, value }) => ({ label: name, to: value }));
      return { ...preview, changes, target: args.recordId ? `Record #${args.recordId}` : preview.target };
    }
    if (args.phase === 'commit') return { status: 'ok', message: 'Saved' };
    return { status: 'ok', records: [] };
  });
  const server = createLiveMcp(run);
  const [serverTransport, client] = InMemoryTransport.createLinkedPair();
  const pending = new Map();
  const requests = [];
  let elicitationId;
  let signalElicitation;
  const elicitationReceived = new Promise((resolve) => { signalElicitation = resolve; });
  let nextId = 0;
  client.onmessage = async (message) => {
    if (message.method === 'elicitation/create') {
      elicitationId = message.id;
      requests.push(message.params);
      signalElicitation();
      if (response !== null) await client.send({ jsonrpc: '2.0', id: message.id, result: response });
    } else if (message.id !== undefined && pending.has(message.id)) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    }
  };
  const handle = serveStdio(() => server, { transport: serverTransport });
  await client.start();
  async function request(method, params) {
    const id = ++nextId;
    const promise = new Promise((resolve) => pending.set(id, resolve));
    await client.send({ jsonrpc: '2.0', id, method, params });
    return promise;
  }
  const capabilities = elicitation ? { elicitation: { form: {} } } : {};
  const modern = revision === '2026-07-28';
  if (!modern) {
    await request('initialize', { protocolVersion: revision, capabilities, clientInfo: { name: 'test', version: '1' } });
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }
  const envelope = modern ? { _meta: {
    'io.modelcontextprotocol/protocolVersion': revision,
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  } } : {};
  const call = (name, args, extra = {}) => request('tools/call', { name, arguments: args, ...envelope, ...extra });
  const cancel = () => client.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: nextId } });
  const respond = (result) => client.send({ jsonrpc: '2.0', id: elicitationId, result });
  return { server: handle, call, calls, requests, request, elicitationReceived, respond, cancel };
}

const text = (reply) => JSON.stringify(reply);

test('legacy client receives a real approval form before the browser commits', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_admin_action', input);
  assert.equal(session.requests.length, 1);
  assert.match(JSON.stringify(session.requests[0]), /Dispatcher/);
  assert.match(JSON.stringify(session.requests[0]), /North/);
  assert.equal(session.requests[0].requestedSchema.properties.confirmed.type, 'boolean');
  assert.equal(session.requests[0].requestedSchema.properties.confirmed.default, undefined);
  assert.deepEqual(session.calls.map(({ args }) => args.phase), ['preview', 'commit']);
  assert.equal(session.calls[1].args.expectedFingerprint, preview.fingerprint);
  assert.ok(session.calls.every(({ signal }) => signal instanceof AbortSignal));
  assert.match(text(result), /Saved/);
});

test('decline, cancel, false or absent confirmation never commit', async (t) => {
  for (const response of [
    { action: 'decline' }, { action: 'cancel' }, { action: 'accept', content: {} },
    { action: 'accept', content: { confirmed: false } },
    { action: 'accept', content: { confirmed: 'true' } },
    { action: 'accept', content: { confirmed: true, extra: 'not requested' } },
  ]) {
    const session = await setup({ response });
    t.after(() => session.server.close());
    const result = await session.call('apply_ibos_admin_action', input);
    assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
    assert.ok(result.error || result.result?.isError);
  }
});

test('clients without form capability cannot authorize writes', async (t) => {
  const session = await setup({ elicitation: false });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_admin_action', input);
  assert.equal(session.requests.length, 0);
  assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
  assert.ok(result.error || result.result?.isError);
});

test('preview failure does not request approval or expose raw browser errors', async (t) => {
  const session = await setup({ runner: async () => { throw new Error('secret browser token'); } });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_admin_action', input);
  assert.equal(session.requests.length, 0);
  assert.doesNotMatch(text(result), /secret browser token/);
  assert.ok(result.error || result.result?.isError);
});

test('unknown commit outcome is an error and asks user to check iBOS before retry', async (t) => {
  const session = await setup({ runner: async ({ phase }) => phase === 'preview' ? structuredClone(preview) : { status: 'unknown' } });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_admin_action', input);
  assert.ok(result.error || result.result?.isError);
  assert.match(text(result), /check iBOS/i);
});

test('strict tool inputs reject confirmation, duplicate fields, unsafe paths and delete fields', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  for (const bad of [
    { ...input, confirmed: true },
    { ...input, section: '/admin/../logout/' },
    { ...input, fields: [{ name: 'route', value: 'a' }, { name: 'route', value: 'b' }] },
    { ...input, operation: 'edit' },
    { ...input, operation: 'delete', recordId: '1' },
    { ...input, operation: 'edit', recordId: '../42' },
    { ...input, fields: [{ name: 'new_password', value: 'private' }] },
    { ...input, fields: [{ name: 'file', value: 'example' }] },
    { ...input, fields: [{ name: 'crew', value: Array(101).fill('A') }] },
    { ...input, fields: [{ name: 'route', value: 'North', confirmed: true }] },
  ]) {
    const result = await session.call('apply_ibos_admin_action', bad);
    assert.ok(result.error || result.result?.isError, text(result));
  }
  assert.equal(session.calls.length, 0);
});

test('save trip sends normalized date and time and exact requested values to preview', async (t) => {
  const session = await setup({ response: { action: 'decline' } });
  t.after(() => session.server.close());
  await session.call('save_ibos_trip', { date: '2040-02-29', time: '07:25', route: 'North', crewRows: 'Two', description: 'Note' });
  assert.deepEqual(session.calls[0].args, { section: '/admin/scheduleview/', operation: 'create', fields: [
    { name: 'date', value: '2040-02-29' }, { name: 'time', value: '07:25:00' },
    { name: 'route', value: 'North' }, { name: 'crew_rows', value: 'Two' }, { name: 'description', value: 'Note' },
  ], phase: 'preview' });
});

test('modern retries reject changed input and replayed request state', async (t) => {
  const session = await setup({ revision: '2026-07-28' });
  t.after(() => session.server.close());
  const first = await session.call('apply_ibos_admin_action', input);
  assert.ok(first.result?.requestState, text(first));
  const extra = { requestState: first.result.requestState, inputResponses: { approval: { action: 'accept', content: { confirmed: true } } } };
  const changed = await session.call('apply_ibos_admin_action', { ...input, fields: [{ name: 'route', value: 'South' }] }, extra);
  assert.ok(changed.error || changed.result?.isError);
  assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
  const resumed = await session.call('apply_ibos_admin_action', input, extra);
  const replay = await session.call('apply_ibos_admin_action', input, extra);
  assert.ok(replay.error || replay.result?.isError);
  assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
  assert.ok(resumed.error || resumed.result?.isError);
});

test('no commit occurs while the native approval request is pending', async (t) => {
  const session = await setup({ response: null });
  t.after(() => session.server.close());
  const result = session.call('apply_ibos_admin_action', input);
  await session.elicitationReceived;
  assert.equal(session.requests.length, 1);
  assert.deepEqual(session.calls.map(({ args }) => args.phase), ['preview']);
  await session.respond({ action: 'decline' });
  await result;
});

test('MCP cancellation aborts the request while a legacy approval is open', { timeout: 3000 }, async (t) => {
  const session = await setup({ response: null });
  t.after(() => session.server.close());
  void session.call('apply_ibos_admin_action', input);
  await session.elicitationReceived;
  const { signal } = session.calls[0];
  const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  await session.cancel();
  await aborted;
  await session.respond({ action: 'accept', content: { confirmed: true } });
  await session.request('ping', {});
  assert.deepEqual(session.calls.map(({ args }) => args.phase), ['preview']);
});

test('modern approval is bound to its signed state and is single-use under concurrency', async (t) => {
  let unblock;
  let notifyCommit;
  const commitStarted = new Promise((resolve) => { notifyCommit = resolve; });
  const gate = new Promise((resolve) => { unblock = resolve; });
  let commits = 0;
  const session = await setup({ revision: '2026-07-28', runner: async ({ phase }) => {
    if (phase === 'preview') return structuredClone(preview);
    commits++;
    notifyCommit();
    await gate;
    return { status: 'ok', message: 'Saved' };
  } });
  t.after(() => { unblock(); return session.server.close(); });
  const first = await session.call('apply_ibos_admin_action', input);
  assert.ok(first.result?.requestState, text(first));
  const state = first.result.requestState;
  const replies = { approval: { action: 'accept', content: { confirmed: true } } };
  const dot = state.lastIndexOf('.');
  const forgedState = state.slice(0, dot + 1) + (state[dot + 1] === 'A' ? 'B' : 'A') + state.slice(dot + 2);
  const forged = await session.call('apply_ibos_admin_action', input, { requestState: forgedState, inputResponses: replies });
  assert.ok(forged.error || forged.result?.isError);
  const one = session.call('apply_ibos_admin_action', input, { requestState: state, inputResponses: replies });
  const two = session.call('apply_ibos_admin_action', input, { requestState: state, inputResponses: replies });
  await commitStarted;
  assert.equal(commits, 1);
  unblock();
  const results = await Promise.all([one, two]);
  assert.equal(results.filter((reply) => reply.error || reply.result?.isError).length, 1);
});

test('expired approval cannot commit', async (t) => {
  const session = await setup({ revision: '2026-07-28' });
  t.after(() => session.server.close());
  const first = await session.call('apply_ibos_admin_action', input);
  assert.ok(first.result?.requestState, text(first));
  const now = Date.now;
  Date.now = () => now() + 6 * 60 * 1000;
  try {
    const retry = await session.call('apply_ibos_admin_action', input, { requestState: first.result.requestState, inputResponses: { approval: { action: 'accept', content: { confirmed: true } } } });
    assert.ok(retry.error || retry.result?.isError);
    assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
  } finally { Date.now = now; }
});

test('changed account or form result from commit is not reported as success', async (t) => {
  for (const status of ['changed', 'access']) {
    const session = await setup({ runner: async ({ phase }) => phase === 'preview' ? structuredClone(preview) : { status } });
    t.after(() => session.server.close());
    const result = await session.call('apply_ibos_admin_action', input);
    assert.ok(result.error || result.result?.isError, text(result));
  }
});

test('browse and inspect forward validated read-only canonical requests', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  await session.call('browse_ibos_admin', { section: '/admin/scheduleview/', page: 2 });
  await session.call('inspect_ibos_form', { section: '/admin/scheduleview/', page: 0, operation: 'edit', recordId: '42' });
  assert.deepEqual(session.calls.map(({ args }) => args), [
    { phase: 'list', section: '/admin/scheduleview/', page: 2 },
    { phase: 'inspect', section: '/admin/scheduleview/', page: 0, operation: 'edit', recordId: '42' },
  ]);
  assert.ok(session.calls.every(({ signal }) => signal instanceof AbortSignal));
});

test('untrusted preview strings cannot insert raw Markdown links into the approval request', async (t) => {
  const hostile = { ...preview, title: '[open](https://attacker.test)', changes: [{ label: '[label](https://attacker.test)', to: '[value](https://attacker.test)' }] };
  const session = await setup({ response: { action: 'decline' }, runner: async () => hostile });
  t.after(() => session.server.close());
  await session.call('apply_ibos_admin_action', input);
  assert.equal(session.requests.length, 1);
  assert.doesNotMatch(session.requests[0].message, /\]\(https:\/\/attacker\.test\)/);
});

test('invalid trip dates and times fail before any browser action', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  const trip = { date: '2040-02-29', time: '07:25', route: 'North', crewRows: 'Two' };
  for (const changes of [{ date: '2040-02-30' }, { time: '24:00' }, { time: '07:99' }, { time: '07:25:60' }]) {
    const result = await session.call('save_ibos_trip', { ...trip, ...changes });
    assert.ok(result.error || result.result?.isError, text(result));
  }
  assert.equal(session.calls.length, 0);
});

test('approval response without request state cannot authorize a commit', async (t) => {
  const session = await setup({ revision: '2026-07-28' });
  t.after(() => session.server.close());
  const reply = await session.call('apply_ibos_admin_action', input, { inputResponses: { approval: { action: 'accept', content: { confirmed: true } } } });
  assert.ok(reply.error || reply.result?.isError, text(reply));
  assert.equal(session.calls.filter(({ args }) => args.phase === 'commit').length, 0);
});

test('state from a different server instance cannot authorize a commit', async (t) => {
  const first = await setup({ revision: '2026-07-28' });
  const other = await setup({ revision: '2026-07-28' });
  t.after(async () => { await first.server.close(); await other.server.close(); });
  const request = await first.call('apply_ibos_admin_action', input);
  assert.ok(request.result?.requestState, text(request));
  const reply = await other.call('apply_ibos_admin_action', input, { requestState: request.result.requestState, inputResponses: { approval: { action: 'accept', content: { confirmed: true } } } });
  assert.ok(reply.error || reply.result?.isError, text(reply));
  assert.equal(other.calls.filter(({ args }) => args.phase === 'commit').length, 0);
});

test('trip approval card includes the account, site, title, target and all real field values', async (t) => {
  const tripPreview = { status: 'ok', account: 'Jakarta dispatcher', title: 'Departure schedule', target: 'New trip', fingerprint: 'trip-form-fingerprint', changes: [
    { label: 'Date', to: '2040-02-29' }, { label: 'Time', to: '07:25:00' }, { label: 'Route', to: 'North' },
    { label: 'Crew', to: 'Two' }, { label: 'Description', to: 'Note' },
  ] };
  const session = await setup({ response: { action: 'decline' }, runner: async () => tripPreview });
  t.after(() => session.server.close());
  await session.call('save_ibos_trip', { date: '2040-02-29', time: '07:25', route: 'North', crewRows: 'Two', description: 'Note' });
  assert.equal(session.requests.length, 1);
  const card = session.requests[0].message;
  for (const value of ['Jakarta dispatcher', 'ibos.id', 'Departure schedule', '/admin/scheduleview/', 'New trip', '2040-02-29', '07:25:00', 'North', 'Two', 'Note']) assert.ok(card.includes(value), `${value} missing from approval card`);
});

test('approved delete commits the exact stable record ID with no input fields', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  const args = { section: '/admin/scheduleview/', operation: 'delete', recordId: '42' };
  const result = await session.call('apply_ibos_admin_action', args);
  assert.ok(!result.error && !result.result?.isError, text(result));
  assert.deepEqual(session.calls.map(({ args: request }) => request), [
    { ...args, fields: [], phase: 'preview' },
    { ...args, fields: [], phase: 'commit', expectedFingerprint: preview.fingerprint },
  ]);
});

test('malformed preview never produces an approval card', async (t) => {
  for (const invalid of [{ ...preview, account: '' }, { ...preview, fingerprint: '' }, { ...preview, changes: 'missing' }, { status: 'ok' }]) {
    const session = await setup({ runner: async () => invalid });
    t.after(() => session.server.close());
    const result = await session.call('apply_ibos_admin_action', input);
    assert.equal(session.requests.length, 0);
    assert.ok(result.error || result.result?.isError, text(result));
  }
});

test('a preview missing a requested field cannot authorize the entire submission', async (t) => {
  const session = await setup({ runner: async () => structuredClone(preview) });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_admin_action', {
    ...input, fields: [...input.fields, { name: 'active', value: true }],
  });
  assert.equal(session.requests.length, 0);
  assert.equal(result.result?.isError, true);
});

const bulkInput = {
  intent: 'Update dispatch records',
  actions: [
    { section: '/admin/scheduleview/', operation: 'edit', recordId: '42', fields: [{ name: 'route', value: 'North' }] },
    { section: '/admin/vehicles/', operation: 'delete', recordId: 'V7' },
  ],
};

test('bulk approval presents the actual operations together before committing either', async (t) => {
  const sessionCalls = [];
  const session = await setup({ response: { action: 'decline' }, runner: async (args) => {
    sessionCalls.push(args);
    return { ...preview, title: args.recordId === '42' ? 'Live schedule' : 'Live vehicles',
      target: args.recordId === '42' ? 'Bus 42' : 'Vehicle V7',
      changes: args.recordId === '42' ? [{ label: 'Actual route', from: 'South', to: 'North' }] : [],
      fingerprint: `form-${args.recordId}` };
  } });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_bulk_actions', bulkInput);
  assert.ok(result.error || result.result?.isError, text(result));
  assert.equal(session.requests.length, 1);
  const card = session.requests[0].message;
  for (const value of ['Dispatcher', 'Update dispatch records', 'edit', '/admin/scheduleview/', '42', 'Bus 42', 'Actual route', 'South', 'North', 'delete', '/admin/vehicles/', 'V7', 'Vehicle V7']) {
    assert.ok(card.includes(value), `${value} missing from bulk approval`);
  }
  assert.deepEqual(sessionCalls.map(({ phase }) => phase), ['preview', 'preview']);
});

test('bulk preview failure never requests approval or starts a write', async (t) => {
  const seen = [];
  const session = await setup({ runner: async (args) => {
    seen.push(args);
    if (args.recordId === 'V7') return { status: 'access' };
    return { ...preview, changes: [{ label: 'route', to: 'North' }] };
  } });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_bulk_actions', bulkInput);
  assert.ok(result.error || result.result?.isError, text(result));
  assert.equal(session.requests.length, 0);
  assert.deepEqual(seen.map(({ phase }) => phase), ['preview', 'preview']);
});

test('bulk unknown outcome is preserved and cannot report success', async (t) => {
  const seen = [];
  const session = await setup({ runner: async (args) => {
    seen.push(args);
    if (args.phase === 'preview') return { ...preview, changes: args.recordId === '42' ? [{ label: 'route', to: 'North' }] : [], fingerprint: `form-${args.recordId}` };
    return { status: 'unknown' };
  } });
  t.after(() => session.server.close());
  const result = await session.call('apply_ibos_bulk_actions', bulkInput);
  assert.equal(session.requests.length, 1);
  assert.ok(result.error || result.result?.isError, text(result));
  assert.match(text(result), /unknown/i);
  assert.match(text(result), /not_started/i);
  assert.equal(seen.filter(({ phase }) => phase === 'commit').length, 1);
});

test('bulk approval binds the whole batch and concurrent signed retries write at most once', async (t) => {
  const session = await setup({ revision: '2026-07-28' });
  t.after(() => session.server.close());
  const call = (args, extra) => session.call('apply_ibos_bulk_actions', args, extra);
  const accept = ({ result }) => ({ requestState: result.requestState,
    inputResponses: { approval: { action: 'accept', content: { confirmed: true } } } });
  const first = await call(bulkInput);
  assert.ok(first.result?.requestState, text(first));
  const duplicate = await call({ ...bulkInput, intent: 'Alternative purpose' });
  assert.ok(duplicate.error || duplicate.result?.isError);
  const changed = await call({ ...bulkInput, actions: bulkInput.actions.toReversed() }, accept(first));
  assert.ok(changed.error || changed.result?.isError);
  const replay = await call(bulkInput, accept(first));
  assert.ok(replay.error || replay.result?.isError);
  assert.equal(session.calls.length, 2);
  const next = await call(bulkInput);
  const results = await Promise.all(Array.from({ length: 8 }, () => call(bulkInput, accept(next))));
  const successes = results.filter((reply) => reply.result?.structuredContent?.status === 'ok');
  assert.equal(successes.length, 1, text(results));
  assert.deepEqual(successes[0].result.structuredContent.items.map((item) => item.outcome), ['success', 'success']);
  assert.deepEqual(session.calls.map(({ args }) => args.phase), ['preview', 'preview', 'preview', 'preview', 'commit', 'commit']);
});

test('bulk partial outcomes survive MCP and raw browser receipts stay private', async (t) => {
  const session = await setup({ runner: async (args) => {
    if (args.phase === 'preview') return { ...preview, changes: args.fields.map(({ name, value }) => ({ label: name, to: value })) };
    return { status: args.operation === 'edit' ? 'invalid' : 'ok', message: 'private receipt' };
  } });
  t.after(() => session.server.close());
  const reply = await session.call('apply_ibos_bulk_actions', bulkInput);
  assert.equal(session.requests.length, 1);
  assert.equal(reply.result.isError, true);
  const result = reply.result.structuredContent;
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.items.map(({ recordId, outcome }) => [recordId, outcome]), [['42', 'rejected'], ['V7', 'success']]);
  assert.deepEqual(JSON.parse(reply.result.content[0].text), result);
  assert.doesNotMatch(text(reply), /private receipt/);
});

test('bulk validation and approval size fail before elicitation', async (t) => {
  const session = await setup();
  t.after(() => session.server.close());
  for (const input of [
    { ...bulkInput, confirmed: true }, { ...bulkInput, actions: [{ ...bulkInput.actions[0], confirmed: true }] },
    { ...bulkInput, actions: [{ section: '/admin/routes/', operation: 'create' }] },
    { ...bulkInput, actions: [{ ...bulkInput.actions[0], fields: [{ name: 'password', value: 'x' }] }] },
    { ...bulkInput, actions: [bulkInput.actions[0], { ...bulkInput.actions[1], recordId: '42', section: '/admin/scheduleview/' }] },
  ]) {
    const reply = await session.call('apply_ibos_bulk_actions', input);
    assert.ok(reply.error || reply.result?.isError, text(reply));
  }
  assert.equal(session.calls.length, 0);
  for (const value of [Array(4).fill('é'.repeat(1800)), ['<'.repeat(2000), '>'.repeat(100)]]) {
    const reply = await session.call('apply_ibos_bulk_actions', { ...bulkInput,
      actions: [{ ...bulkInput.actions[0], fields: [{ name: 'route', value }] }] });
    assert.match(text(reply), /split/i);
  }
  assert.equal(session.requests.length, 0);
  assert.deepEqual(session.calls.map(({ args }) => args.phase), ['preview']);
});

test('bulk review uses one escaped line per action and shows requested and resolved values', async (t) => {
  const session = await setup({ response: { action: 'decline' }, runner: async () => ({
    ...preview, title: 'Dispatch\n[link](https://example.org)', target: 'Today’s routes',
    changes: [{ label: 'Destination', from: ['Old'], to: ['A', 'B'] }, { label: 'Enabled', from: true, to: false }],
  }) });
  t.after(() => session.server.close());
  await session.call('apply_ibos_bulk_actions', { intent: 'Correct dispatch', actions: [{
    ...bulkInput.actions[0], fields: [{ name: 'route', value: ['B', 'A'] }, { name: 'active', value: false }],
  }] });
  assert.equal(session.requests.length, 1);
  const card = session.requests[0].message;
  assert.ok(Buffer.byteLength(card) <= 12 * 1024);
  assert.doesNotMatch(card, /\]\(https:|Dispatch\n/);
  const line = card.split('\n').at(-1);
  for (const part of ['edit', '/admin/scheduleview/', '42', 'Today’s routes', 'Destination', '"from": ["Old"]',
    '"requested": ["B", "A"]', '"to": ["A", "B"]', '"from": true', '"to": false']) assert.ok(line.includes(part), part);
});
