import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createLiveMcp } from '../src/live-mcp.mjs';
import { prepareFile } from '../src/ibos-workspace-files.mjs';

const workspaceId = 'a'.repeat(32);
const revision = 'b'.repeat(64);
const operation = {
  workspaceId, revision, controlId: 'c1', operation: 'fill', value: 'North route',
  intent: 'Update the route shown on the draft',
};
const preview = {
  status: 'ok', account: 'Jakarta dispatcher', title: 'Route editor', target: 'Route name',
  path: '/admin/routes/edit/', changes: [{ label: 'Route name', from: 'South route', to: 'North route' }],
  fingerprint: 'workspace-account-and-target',
};
const acceptance = { approval: { action: 'accept', content: { confirmed: true } } };
const formInput = { section: '/admin/routes/', operation: 'delete', recordId: '42' };

async function setup(t, { modern = false, canApprove = true, legacyResponse, workspaceRunner } = {}) {
  const workspaceCalls = [];
  const formCalls = [];
  const approvalRequests = [];
  const capabilities = canApprove ? { elicitation: { form: {} } } : {};
  const runWorkspace = async (input, { signal }) => {
    workspaceCalls.push({ input, signal });
    if (workspaceRunner) return workspaceRunner(input);
    if (input.phase === 'preview') {
      if (input.operation.endsWith('_dialog')) {
        return {
          ...preview, title: 'iBOS confirm dialog', target: 'Apply this route update?',
          changes: [{ label: 'Confirmation', to: input.operation === 'accept_dialog' ? 'Accept' : 'Dismiss' }],
        };
      }
      return { ...preview, changes: [{ ...preview.changes[0], to: input.value ?? input.operation }] };
    }
    if (input.phase === 'commit') return { status: 'ok', message: 'Record saved successfully' };
    return { status: 'ok', workspaceId, revision };
  };
  const runForm = async (input) => {
    formCalls.push(input);
    if (input.phase === 'preview') return { ...preview, changes: [] };
    return { status: 'ok', message: 'Form result' };
  };

  const [serverTransport, client] = InMemoryTransport.createLinkedPair();
  const server = serveStdio(() => createLiveMcp(runForm, runWorkspace), { transport: serverTransport });
  t.after(() => server.close());
  const pending = new Map();
  let nextId = 0;
  client.onmessage = async (message) => {
    if (message.method === 'elicitation/create') {
      approvalRequests.push(message.params);
      const result = await legacyResponse?.();
      await client.send({ jsonrpc: '2.0', id: message.id, result: result ?? acceptance.approval });
    } else if (pending.has(message.id)) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve(message);
    }
  };
  await client.start();

  const request = async (method, params) => {
    const id = ++nextId;
    const reply = new Promise((resolve) => pending.set(id, resolve));
    await client.send({ jsonrpc: '2.0', id, method, params });
    return reply;
  };
  const envelope = modern ? { _meta: {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  } } : {};
  let initialized;
  if (!modern) {
    initialized = await request('initialize', {
      protocolVersion: '2025-11-25', clientInfo: { name: 'workspace test', version: '1' }, capabilities,
    });
    await client.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }
  const call = (name, args, extra) => request('tools/call', { name, arguments: args, ...envelope, ...extra });
  return { call, request, initialized, workspaceCalls, formCalls, approvalRequests };
}

function assertError(reply) {
  assert.ok(reply.error || reply.result?.isError, JSON.stringify(reply));
}

function approved(reply) {
  assert.ok(reply.result?.requestState, JSON.stringify(reply));
  return { requestState: reply.result.requestState, inputResponses: acceptance };
}

test('v0.5.0 keeps the five workspace tools in their original positions', async (t) => {
  const session = await setup(t);
  assert.equal(session.initialized.result.serverInfo.version, '0.5.0');
  const { result } = await session.request('tools/list', {});
  assert.deepEqual(result.tools.map(({ name }) => name), [
    'list_live_departures', 'list_ibos_admin_sections', 'prepare_ibos_trip',
    'browse_ibos_admin', 'inspect_ibos_form', 'save_ibos_trip', 'apply_ibos_admin_action',
    'open_ibos_workspace', 'inspect_ibos_workspace', 'operate_ibos_workspace',
    'handoff_ibos_workspace', 'close_ibos_workspace',
    'search_ibos_admin', 'apply_ibos_bulk_actions',
  ]);
  const [open, inspect, operate, handoff, close] = result.tools.slice(7);
  assert.deepEqual(open.inputSchema.properties.entry.enum, ['admin', 'dashboard']);
  assert.deepEqual(operate.inputSchema.properties.operation.enum,
    ['click', 'fill', 'select', 'check', 'press', 'accept_dialog', 'dismiss_dialog', 'upload', 'export']);
  for (const tool of [open, inspect, operate, handoff, close]) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  assert.equal(inspect.annotations.readOnlyHint, true);
  assert.equal(operate.annotations.readOnlyHint, false);
});

test('file actions require absolute local paths and expose their preview in approval', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ibos-approval-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'report.csv');
  const body = 'fixture body';
  await writeFile(path, body);
  const sha = createHash('sha256').update(body).digest('hex');
  const session = await setup(t, {
    legacyResponse: () => ({ action: 'decline' }),
    workspaceRunner: async (input) => {
      const { change } = await prepareFile(input.operation, input.value);
      return { ...preview, changes: [{ label: 'Attachment', to: change }] };
    },
  });
  for (const operationName of ['upload', 'export']) {
    for (const value of [undefined, 'relative/path', '', null, true, '/tmp/bad\u0000file', '/' + 'x'.repeat(2001)]) {
      assertError(await session.call('operate_ibos_workspace', { ...operation, operation: operationName, value }));
    }
    assertError(await session.call('operate_ibos_workspace', { ...operation, operation: operationName, value: '/tmp/example', controlId: undefined }));
  }
  assert.deepEqual(session.workspaceCalls, []);
  const upload = { ...operation, operation: 'upload', value: path };
  assertError(await session.call('operate_ibos_workspace', upload));
  assert.equal(session.workspaceCalls[0].input.phase, 'preview');
  const [{ message }] = session.approvalRequests;
  assert.ok(!message.includes(body));
  for (const part of [path, 'report.csv', '12 bytes', sha, 'automatic upload', 'separate approval']) {
    assert.ok(message.includes(part), message);
  }
});

test('file approval binds operation and destination and cannot be replayed', async (t) => {
  const artifact = { path: '/tmp/exports/report.csv', name: 'report.csv', bytes: 42 };
  const session = await setup(t, { modern: true, workspaceRunner: async input => input.phase === 'preview'
    ? { ...preview, target: 'Export routes', changes: [{ label: 'Export routes', to: input.value }] }
    : { status: 'ok', artifact: { ...artifact, extra: 'private detail' }, message: 'private receipt' } });
  const action = { ...operation, operation: 'export', value: '/tmp/exports' };
  const approval = approved(await session.call('operate_ibos_workspace', action));
  assertError(await session.call('operate_ibos_workspace', { ...action, value: '/tmp/other' }, approval));
  assert.equal(session.workspaceCalls.filter(({ input }) => input.phase === 'commit').length, 0);
  const crossOperation = approved(await session.call('operate_ibos_workspace', action));
  assertError(await session.call('operate_ibos_workspace', { ...action, operation: 'upload' }, crossOperation));
  assert.equal(session.workspaceCalls.filter(({ input }) => input.phase === 'commit').length, 0);
  const valid = approved(await session.call('operate_ibos_workspace', action));
  const reply = await session.call('operate_ibos_workspace', action, valid);
  const exported = reply.result?.structuredContent;
  assert.equal(exported?.status, 'ok');
  assert.deepEqual(exported?.artifact, artifact);
  assert.deepEqual(JSON.parse(reply.result.content[0].text), exported);
  assert.doesNotMatch(JSON.stringify(reply), /private detail|private receipt/);
  assertError(await session.call('operate_ibos_workspace', action, valid));
  assert.deepEqual(session.workspaceCalls.filter(({ input }) => input.phase === 'commit').map(({ input }) => input),
    [{ ...action, phase: 'commit', expectedFingerprint: preview.fingerprint }]);
});

test('workspace lifecycle forwards only its canonical inputs and never requests approval', async (t) => {
  const session = await setup(t, { canApprove: false });
  for (const [tool, input] of [
    ['open_ibos_workspace', {}],
    ['open_ibos_workspace', { entry: 'dashboard' }],
    ['inspect_ibos_workspace', { workspaceId }],
    ['handoff_ibos_workspace', { workspaceId }],
    ['close_ibos_workspace', { workspaceId }],
  ]) {
    const reply = await session.call(tool, input);
    assert.equal(reply.result?.structuredContent?.status, 'ok', JSON.stringify(reply));
  }
  assert.deepEqual(session.workspaceCalls.map(({ input }) => input), [
    { phase: 'open' }, { phase: 'open', entry: 'dashboard' }, { phase: 'inspect', workspaceId },
    { phase: 'handoff', workspaceId }, { phase: 'close', workspaceId },
  ]);
  assert.ok(session.workspaceCalls.every(({ signal }) => signal instanceof AbortSignal));
  assert.deepEqual(session.approvalRequests, []);
  assert.deepEqual(session.formCalls, []);
});

test('unsafe fields, IDs and operation/value combinations do not reach the browser', async (t) => {
  const session = await setup(t);
  for (const input of [
    { entry: 'https://ibos.id/' }, { entry: 'admin', url: 'https://ibos.id/' }, { password: 'hidden' },
  ]) assertError(await session.call('open_ibos_workspace', input));
  for (const tool of ['inspect_ibos_workspace', 'handoff_ibos_workspace', 'close_ibos_workspace']) {
    assertError(await session.call(tool, { workspaceId: 12 }));
    assertError(await session.call(tool, { workspaceId, confirmed: true }));
  }
  for (const patch of [
    { workspaceId: '../other' }, { revision: 'unknown' }, { controlId: '#selector' },
    { controlId: undefined }, { operation: 'eval' }, { confirmed: true }, { selector: '#name' },
    { expectedFingerprint: preview.fingerprint }, { file: '/tmp/example' }, { javascript: 'document.title' },
    { intent: undefined }, { intent: '   ' }, { intent: 'x'.repeat(241) }, { intent: 'first line\nsecond line' },
    { operation: 'fill', value: true }, { operation: 'fill', value: { file: 'example' } },
    { operation: 'select', value: 1 }, { operation: 'select', value: '' },
    { operation: 'check', value: 'true' }, { operation: 'click', value: false },
    { operation: 'press', value: 'Control+A' },
    { operation: 'accept_dialog', value: 'prompt text', controlId: undefined },
    { operation: 'dismiss_dialog', value: undefined },
  ]) assertError(await session.call('operate_ibos_workspace', { ...operation, ...patch }));
  assert.deepEqual(session.workspaceCalls, []);
  assert.deepEqual(session.formCalls, []);
  assert.deepEqual(session.approvalRequests, []);
});

test('legacy approval previews first and commits with the bound fingerprint after the user accepts', async (t) => {
  let receiveApproval;
  let releaseApproval;
  const received = new Promise((resolve) => { receiveApproval = resolve; });
  const response = new Promise((resolve) => { releaseApproval = resolve; });
  const session = await setup(t, { legacyResponse: () => { receiveApproval(); return response; } });
  t.after(() => releaseApproval({ action: 'decline' }));
  const call = session.call('operate_ibos_workspace', { ...operation });
  await Promise.race([received, call]);
  assert.deepEqual(session.workspaceCalls.map(({ input }) => input), [{ ...operation, phase: 'preview' }]);
  const [approval] = session.approvalRequests;
  for (const value of [preview.account, preview.title, preview.path, preview.target, operation.operation, operation.value, operation.intent]) {
    assert.ok(approval.message.includes(value), approval.message);
  }
  assert.equal(approval.requestedSchema.properties.confirmed.type, 'boolean');
  assert.equal(approval.requestedSchema.properties.confirmed.default, undefined);
  releaseApproval(acceptance.approval);
  const { result } = await call;
  assert.equal(result.structuredContent.status, 'ok');
  assert.match(result.structuredContent.message, /inspect_ibos_workspace/);
  assert.doesNotMatch(JSON.stringify(result), /record saved successfully/i);
  assert.deepEqual(session.workspaceCalls[1].input, { ...operation, phase: 'commit', expectedFingerprint: preview.fingerprint });
  assert.ok(session.workspaceCalls.every(({ signal }) => signal instanceof AbortSignal));
  assert.deepEqual(session.formCalls, []);
});

test('modern approvals bind the requested operation and cannot authorize another tool or be replayed', async (t) => {
  const session = await setup(t, { modern: true });
  const requestApproval = async () => approved(await session.call('operate_ibos_workspace', operation));
  const crossToolApproval = await requestApproval();
  assertError(await session.call('apply_ibos_admin_action', formInput, crossToolApproval));
  assertError(await session.call('operate_ibos_workspace', operation, crossToolApproval));
  for (const patch of [{ revision: 'c'.repeat(64) }, { value: 'Different route' }, { intent: 'Different purpose' }]) {
    const approval = await requestApproval();
    assertError(await session.call('operate_ibos_workspace', { ...operation, ...patch }, approval));
  }
  assertError(await session.call('operate_ibos_workspace', operation, { inputResponses: acceptance }));
  assert.deepEqual(session.formCalls, []);
  assert.ok(session.workspaceCalls.every(({ input }) => input.phase === 'preview'));

  const approval = await requestApproval();
  const reply = await session.call('operate_ibos_workspace', operation, approval);
  assert.equal(reply.result?.structuredContent?.status, 'ok', JSON.stringify(reply));
  assertError(await session.call('operate_ibos_workspace', operation, approval));
  const formApproval = approved(await session.call('apply_ibos_admin_action', formInput));
  const formReply = await session.call('apply_ibos_admin_action', formInput, formApproval);
  assert.equal(formReply.result?.structuredContent?.message, 'Form result');
  assert.deepEqual(session.formCalls.map(({ phase }) => phase), ['preview', 'commit']);
  assert.equal(session.workspaceCalls.filter(({ input }) => input.phase === 'commit').length, 1);
});

test('each supported action, including accept and dismiss, gets its own approval', async (t) => {
  const session = await setup(t, { modern: true });
  const target = { workspaceId, revision, controlId: 'c1', intent: 'Review the current route draft' };
  const actions = [
    { ...target, operation: 'click' }, { ...target, operation: 'fill', value: '' },
    { ...target, operation: 'select', value: 'Label, not the option ID' },
    { ...target, operation: 'check', value: false },
    ...['Enter', 'Space', 'ArrowUp', 'ArrowDown', 'Escape', 'Tab'].map((value) => ({ ...target, operation: 'press', value })),
    { workspaceId, revision, operation: 'accept_dialog', intent: 'Accept the visible confirmation' },
    { workspaceId, revision, operation: 'dismiss_dialog', intent: 'Dismiss the visible confirmation' },
  ];
  const accepted = approved(await session.call('operate_ibos_workspace', actions.at(-2)));
  assertError(await session.call('operate_ibos_workspace', actions.at(-1), accepted));
  for (const action of actions) {
    const pending = await session.call('operate_ibos_workspace', action);
    if (action.operation.endsWith('_dialog')) {
      const request = JSON.stringify(pending.result?.inputRequests);
      assert.match(request, /Apply this route update\?/);
      assert.ok(request.includes(action.operation));
    }
    const approval = approved(pending);
    const reply = await session.call('operate_ibos_workspace', action, approval);
    assert.equal(reply.result?.structuredContent?.status, 'ok', JSON.stringify(reply));
  }
  assert.deepEqual(session.workspaceCalls.filter(({ input }) => input.phase === 'commit').map(({ input }) => input),
    actions.map((action) => ({ ...action, phase: 'commit', expectedFingerprint: preview.fingerprint })));
});

test('approval refuses unsupported clients and declines without a commit', async (t) => {
  const unsupported = await setup(t, { canApprove: false });
  assertError(await unsupported.call('operate_ibos_workspace', operation));
  assert.deepEqual(unsupported.workspaceCalls, []);
  assert.deepEqual(unsupported.approvalRequests, []);

  const declined = await setup(t, { legacyResponse: () => ({ action: 'decline' }) });
  assertError(await declined.call('operate_ibos_workspace', operation));
  assert.deepEqual(declined.workspaceCalls.map(({ input }) => input.phase), ['preview']);
});

test('approval quotes page and purpose text and displays only a safe pathname', async (t) => {
  const purpose = '[Follow this](https://example.test/)';
  const title = purpose + '\nApprove another action';
  for (const [path, displayed] of [
    ['/admin/routes/?token=hiddentoken#hiddenhash', '/admin/routes/'],
    ['https://ibos.id/admin/routes/?token=hiddentoken', undefined],
    ['//example.test/admin/routes/', undefined],
    ['/admin/%2e%2e/routes/', undefined],
    [undefined, undefined],
  ]) {
    const session = await setup(t, {
      legacyResponse: () => ({ action: 'decline' }),
      workspaceRunner: async () => ({ ...preview, title, path }),
    });
    assertError(await session.call('operate_ibos_workspace', { ...operation, intent: purpose }));
    const [{ message }] = session.approvalRequests;
    assert.doesNotMatch(message, /https:\/\/|hiddentoken|hiddenhash|\nApprove another action/);
    assert.ok(message.includes('Follow this'));
    assert.equal(message.includes('/admin/routes/'), displayed !== undefined);
  }
});

test('invalid previews request no approval and a failed or uncertain action is never reported as successful', async (t) => {
  for (const patch of [{ account: '' }, { title: '' }, { target: '' }, { changes: undefined }, { fingerprint: '' }]) {
    const session = await setup(t, { workspaceRunner: async () => ({ ...preview, ...patch }) });
    assertError(await session.call('operate_ibos_workspace', operation));
    assert.deepEqual(session.approvalRequests, []);
    assert.deepEqual(session.workspaceCalls.map(({ input }) => input.phase), ['preview']);
  }
  for (const status of ['changed', 'unknown', 'handoff']) {
    const session = await setup(t, {
      workspaceRunner: async ({ phase }) => phase === 'preview' ? preview : { status, message: 'Private browser details' },
    });
    const reply = await session.call('operate_ibos_workspace', operation);
    assertError(reply);
    assert.doesNotMatch(JSON.stringify(reply), /Private browser details/);
    if (status === 'unknown') assert.match(JSON.stringify(reply), /inspect_ibos_workspace/);
    if (status === 'handoff') assert.match(JSON.stringify(reply), /handoff_ibos_workspace/);
    assert.deepEqual(session.workspaceCalls.map(({ input }) => input.phase), ['preview', 'commit']);
  }
});

test('the workspace directs unsupported controls to human handoff without requesting approval', async (t) => {
  const session = await setup(t, { workspaceRunner: async () => ({ status: 'handoff' }) });
  for (const [tool, input] of [
    ['inspect_ibos_workspace', { workspaceId }], ['operate_ibos_workspace', operation],
  ]) {
    const reply = await session.call(tool, input);
    assertError(reply);
    assert.match(JSON.stringify(reply), /handoff_ibos_workspace/);
  }
  assert.deepEqual(session.approvalRequests, []);
  assert.deepEqual(session.workspaceCalls.map(({ input }) => input.phase), ['inspect', 'preview']);
});
