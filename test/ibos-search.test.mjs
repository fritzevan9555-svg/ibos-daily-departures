import assert from 'node:assert/strict';
import test from 'node:test';
import { createIbosSearch, registerIbosSearchTool } from '../src/ibos-search.mjs';

const section = '/admin/scheduleview/';
const row = (recordId, summary, extra = {}) => ({ recordId, summary, canEdit: true, canDelete: false, ...extra });
const input = { section, query: 'jakarta 2026-12-12' };

test('matches all normalized terms in visible summaries and returns only public fields', async () => {
  const calls = [];
  const search = createIbosSearch(async (args, options) => {
    calls.push([args, options]);
    return { status: 'ok', rows: [row('42', 'Jákarta · 2026-12-12', { secret: 'hidden' }), row('43', 'Jakarta · other date')] };
  });
  const result = await search(input);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.records, [{ section, page: 0, recordId: '42', canEdit: true, canDelete: false, summary: 'Jákarta · 2026-12-12' }]);
  assert.deepEqual(calls[0][0], { phase: 'list', section });
  assert.ok(calls[0][1].signal instanceof AbortSignal);
});

test('stable IDs match exactly and explicit ID queries do not search summaries', async () => {
  const search = createIbosSearch(async () => ({ status: 'ok', rows: [row('42', 'A'), row('142', '42'), row(null, '42')] }));
  assert.deepEqual((await search({ section, query: 'id:42' })).records.map((r) => r.recordId), ['42']);
  assert.deepEqual((await search({ section, query: '#42' })).records.map((r) => r.recordId), ['42']);
  assert.deepEqual((await search({ section, query: '42' })).records.map((r) => r.recordId), ['42', '142', null]);
});

test('continues within a page without dropping matches', async () => {
  const search = createIbosSearch(async () => ({ status: 'ok', rows: [row('1', 'bus'), row('2', 'other'), row('3', 'bus'), row('4', 'bus')] }));
  const first = await search({ section, query: 'bus', limit: 1 });
  const second = await search({ section, query: 'bus', limit: 1, ...first.continuation });
  const third = await search({ section, query: 'bus', limit: 1, ...second.continuation });
  assert.deepEqual([first, second, third].flatMap((result) => result.records.map((item) => item.recordId)), ['1', '3', '4']);
  assert.equal(third.continuation, null);
});

test('follows only verified next pages and retries a failed later page', async () => {
  const seen = [];
  const search = createIbosSearch(async (args) => {
    seen.push(args.page ?? 0);
    if (args.page === 1) return { status: 'access' };
    return { status: 'ok', rows: [row('1', 'bus')], nextPage: 1 };
  });
  const result = await search({ section, query: 'bus' });
  assert.equal(result.status, 'partial');
  assert.equal(result.reason, 'access');
  assert.deepEqual(result.continuation, { startPage: 1, startOffset: 0 });
  assert.deepEqual(seen, [0, 1]);
  const bad = await createIbosSearch(async () => ({ status: 'ok', rows: [], nextPage: 0 }))({ section, query: 'bus' });
  assert.equal(bad.status, 'partial');
  assert.equal(bad.reason, 'pagination');
});

test('reports page bounds and source row cap without claiming complete coverage', async () => {
  const search = createIbosSearch(async ({ page }) => ({ status: 'ok', rows: [], nextPage: (page ?? 0) + 1 }));
  const result = await search({ section, query: 'bus', maxPages: 2 });
  assert.equal(result.reason, 'maxPages');
  assert.deepEqual(result.continuation, { startPage: 2, startOffset: 0 });
  const capped = await createIbosSearch(async () => ({ status: 'ok', rows: Array.from({ length: 100 }, (_, i) => row(String(i), 'other')) }))({ section, query: 'bus' });
  assert.equal(capped.status, 'partial');
  assert.equal(capped.reason, 'row_cap');
});

test('validates strict input before invoking the list hook', async () => {
  let calls = 0;
  const search = createIbosSearch(async () => { calls++; });
  for (const bad of [
    { section, query: ' ' }, { section: '/admin/users/', query: 'x' },
    { section, query: 'x', limit: 51 }, { section, query: 'x', maxPages: 0 },
    { section, query: 'x', unknown: true }, { section, query: 'x', startOffset: 101 },
  ]) assert.equal((await search(bad)).status, 'invalid');
  assert.equal(calls, 0);
});

test('cancellation and deadline bound even a runner that ignores abort', async () => {
  const controller = new AbortController();
  const signals = [];
  const search = createIbosSearch(async (_args, { signal }) => {
    signals.push(signal);
    return new Promise(() => {});
  }, { timeoutMs: 25 });
  const pending = search({ section, query: 'x' }, { signal: controller.signal });
  controller.abort();
  assert.equal((await pending).reason, 'cancelled');
  assert.equal((await search({ section, query: 'x' }, { signal: controller.signal })).reason, 'cancelled');
  assert.equal(signals.length, 1);
  assert.equal((await search({ section, query: 'x' })).reason, 'timeout');
  assert.equal(signals.length, 2);
  assert.ok(signals.every((signal) => signal.aborted));
});

test('registers a strict read-only tool and forwards the request signal', async () => {
  let registration;
  let seenSignal;
  registerIbosSearchTool({ registerTool: (...args) => { registration = args; } }, async (_input, { signal }) => {
    seenSignal = signal;
    return { status: 'ok', rows: [] };
  });
  const [name, config, handler] = registration;
  assert.equal(name, 'search_ibos_admin');
  assert.equal(config.annotations.readOnlyHint, true);
  assert.equal(config.inputSchema.safeParse({ section, query: 'x', extra: true }).success, false);
  const controller = new AbortController();
  const result = await handler({ section, query: 'x' }, { mcpReq: { signal: controller.signal } });
  assert.equal(result.structuredContent.status, 'ok');
  assert.ok(seenSignal instanceof AbortSignal);
});

test('handles unavailable pages, malformed next links, and changed accounts safely', async () => {
  for (const status of ['access', 'layout', 'not_found']) {
    const result = await createIbosSearch(async () => ({ status }))({ section, query: 'bus' });
    assert.equal(result.status, 'error');
    assert.equal(result.reason, status);
    assert.deepEqual(result.continuation, { startPage: 0, startOffset: 0 });
  }
  for (const nextPage of [-1, 2, '1', null, 1000001]) {
    const result = await createIbosSearch(async () => ({ status: 'ok', rows: [], nextPage }))({ section, query: 'bus' });
    assert.equal(result.reason, 'pagination');
    assert.equal(result.continuation, null);
  }
  const changed = await createIbosSearch(async ({ page }) => page === undefined
    ? { status: 'ok', account: 'first', rows: [row('1', 'bus')], nextPage: 1 }
    : { status: 'ok', account: 'second', rows: [row('2', 'bus')] })({ section, query: 'bus' });
  assert.equal(changed.reason, 'access');
  assert.deepEqual(changed.records, []);
});

test('reports a capped page and retains an observed next page', async () => {
  const search = createIbosSearch(async ({ page }) => page === undefined ? ({
    status: 'ok', rows: Array.from({ length: 100 }, (_, i) => row(String(i), 'other')), nextPage: 1,
  }) : ({ status: 'ok', rows: [row('next', 'bus')] }));
  const result = await search({ section, query: 'bus' });
  assert.equal(result.reason, 'row_cap');
  assert.deepEqual(result.cappedPages, [0]);
  assert.deepEqual(result.records.map((item) => item.recordId), ['next']);
  assert.equal(result.continuation, null);
});

test('matches whitespace and mixed exact ID and summary terms', async () => {
  const search = createIbosSearch(async () => ({ status: 'ok', rows: [row('TRIP42', 'Jakarta'), row('TRIP420', 'Jakarta')] }));
  assert.deepEqual((await search({ section, query: ' trip42\t  jakarta\n' })).records.map((item) => item.recordId), ['TRIP42']);
  assert.deepEqual((await search({ section, query: 'id:  trip42' })).records.map((item) => item.recordId), ['TRIP42']);
});

test('applies the default and maximum result bounds with a resumable offset', async () => {
  const rows = Array.from({ length: 52 }, (_, index) => row(String(index), 'a'.repeat(300)));
  const search = createIbosSearch(async () => ({ status: 'ok', rows }));
  const base = { section, query: 'a' };
  const defaultLimit = await search(base);
  assert.equal(defaultLimit.records.length, 20);
  const maxLimit = await search({ ...base, limit: 50 });
  assert.equal(maxLimit.records.length, 50);
  assert.deepEqual(maxLimit.continuation, { startPage: 0, startOffset: 50 });
  const remaining = await search({ ...base, ...maxLimit.continuation });
  assert.deepEqual(remaining.records.map((item) => item.recordId), ['50', '51']);
  assert.equal(remaining.continuation, null);
});

test('initial errors are MCP errors and later empty-page failures remain partial', async () => {
  let handler;
  registerIbosSearchTool({ registerTool: (_name, _config, fn) => { handler = fn; } }, async () => ({ status: 'access' }));
  const response = await handler({ section, query: 'x' }, { mcpReq: {} });
  assert.equal(response.isError, true);
  assert.equal(response.structuredContent.status, 'error');
  const search = createIbosSearch(async ({ page }) => page === undefined
    ? { status: 'ok', rows: [], nextPage: 1 }
    : { status: 'not_found' });
  const later = await search({ section, query: 'x' });
  assert.equal(later.status, 'partial');
  assert.equal(later.reason, 'not_found');
});
