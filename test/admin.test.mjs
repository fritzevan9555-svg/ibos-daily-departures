import assert from 'node:assert/strict';
import test from 'node:test';
import { listIbosAdminSections, prepareIbosTrip, prepareTripPage, readAdminPage } from '../src/ibos-admin.mjs';

const input = { date: '2040-02-29', time: '07:25', route: 'Fable Wharf', crewRows: 'Two seats', description: 'Fixture' };
function formFixture() {
  const events = [];
  const form = { method: 'post', submit() { throw new Error('submit forbidden'); }, requestSubmit() { throw new Error('requestSubmit forbidden'); } };
  const field = (id, tagName, value = '') => ({ id, name: id, tagName, type: tagName === 'INPUT' ? 'text' : '', value, form, disabled: false, dispatchEvent(event) { events.push([id, event.type]); return true; } });
  const fields = {
    date: field('date', 'INPUT'), time: field('time', 'INPUT'),
    route: field('route', 'SELECT'), crew_rows: field('crew_rows', 'SELECT'),
    description: field('description', 'TEXTAREA'),
  };
  fields.route.options = [{ textContent: 'Fable   Wharf', value: 'r1', disabled: false }];
  fields.crew_rows.options = [{ textContent: 'Two seats', value: 'c1', disabled: false }];
  const document = { querySelectorAll(selector) { return selector.startsWith('#') && fields[selector.slice(1)] ? [fields[selector.slice(1)]] : []; } };
  return { document, fields, events };
}
const location = { origin: 'https://ibos.id', pathname: '/admin/scheduleview/new/' };

test('trip page validates origin, form and choices before any mutations', () => {
  for (const change of [
    (f) => { f.fields.date.form.method = 'get'; },
    (f) => { f.fields.route.options[0].textContent = 'Other'; },
    (f) => { f.fields.route.options.push({ ...f.fields.route.options[0], value: 'r2' }); },
    (f) => { f.fields.route.options[0].value = ' '; },
    (f) => { f.fields.crew_rows.options.push({ textContent: 'Other crew', value: 'c1' }); },
  ]) {
    const f = formFixture(); change(f);
    assert.notEqual(prepareTripPage({ ...input, time: '07:25:00' }, f.document, location).status, 'ok');
    assert.deepEqual(f.events, []);
    assert.equal(f.fields.date.value, '');
  }
  const f = formFixture();
  assert.notEqual(prepareTripPage(input, f.document, { ...location, origin: 'https://example.test' }).status, 'ok');
  assert.notEqual(prepareTripPage(input, f.document, { ...location, pathname: '/admin/scheduleview/' }).status, 'ok');
  assert.deepEqual(f.events, []);
});

test('trip page sets only requested fields and dispatches events', () => {
  const f = formFixture();
  assert.equal(prepareTripPage({ ...input, time: '07:25:00' }, f.document, location).status, 'ok');
  assert.deepEqual(Object.fromEntries(Object.entries(f.fields).map(([k, v]) => [k, v.value])), {
    date: '2040-02-29', time: '07:25:00', route: 'r1', crew_rows: 'c1', description: 'Fixture',
  });
  assert.deepEqual(f.events, ['date', 'time', 'route', 'crew_rows', 'description'].flatMap((name) => [[name, 'input'], [name, 'change']]));
});

test('admin page only returns safe rendered navigation paths', () => {
  const anchors = [
    ['Schedule', 'https://ibos.id/admin/scheduleview/'], ['Master Schedule', '/admin/masterscheduleview/'],
    ['Delete', '/admin/scheduleview/delete/'], ['New', '/admin/scheduleview/new/'], ['Profile', '/admin/profile/'],
    ['Query', '/admin/scheduleview/?x=1'], ['Outside', 'https://other.test/admin/other/'],
  ].map(([textContent, href]) => ({ textContent, getAttribute: () => href, getClientRects: () => [{}], closest: () => null }));
  const doc = { querySelectorAll: (selector) => selector.includes('a') ? anchors : [] };
  const result = readAdminPage(null, doc, { origin: 'https://ibos.id', pathname: '/admin' });
  assert.deepEqual(result.sections, [{ label: 'Schedule', path: '/admin/scheduleview/' }, { label: 'Master Schedule', path: '/admin/masterscheduleview/' }]);
  assert.notEqual(readAdminPage(null, doc, { origin: 'https://ibos.id', pathname: '/login' }).status, 'ok');
});

test('invalid inputs do not start the browser', async () => {
  let calls = 0;
  const execute = async () => { calls++; throw new Error('should not run'); };
  for (const bad of [{ date: '2040-02-30' }, { time: '24:00' }, { route: '' }, { crewRows: '' }, { routeId: 'r1' }]) {
    await assert.rejects(prepareIbosTrip({ ...input, ...bad }, execute));
  }
  assert.equal(calls, 0);
});

test('runner accepts one marker on stderr, controls TaskSpace and never submits', async () => {
  const f = formFixture();
  let handedOff = false;
  let finished = false;
  const execute = async (command, args, options) => {
    assert.equal(command, 'ego-browser');
    assert.deepEqual(args.slice(0, 2), ['nodejs', '-e']);
    assert.equal(options.shell, false);
    assert.ok(options.timeout > 0 && options.maxBuffer > 0);
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let line = '';
    await new AsyncFunction('taskSpace', 'console', args[2])(async () => ({
      page: () => ({ goto: async (url) => assert.equal(url, 'https://ibos.id/admin/scheduleview/new/?url=/admin/scheduleview/'), evaluate: async (fn, data) => fn(data, f.document, location) }),
      handOff: async () => { handedOff = true; }, finish: async () => { finished = true; },
    }), { log: (value) => { line = value; } });
    return { stdout: '', stderr: line };
  };
  const result = await prepareIbosTrip(input, execute);
  assert.equal(result.time, '07:25:00');
  assert.equal(result.route, 'Fable Wharf');
  assert.equal(handedOff, true);
  assert.equal(finished, false);
  await assert.rejects(listIbosAdminSections(async () => ({ stdout: 'IBOS_ADMIN_JSON {}', stderr: 'IBOS_ADMIN_JSON {}' })));
});

test('admin runner navigates fixed dashboard and closes only its TaskSpace', async () => {
  let finished = false;
  const execute = async (_command, args) => {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let line = '';
    await new AsyncFunction('taskSpace', 'console', args[2])(async () => ({
      page: () => ({ goto: async (url) => assert.equal(url, 'https://ibos.id/admin'), evaluate: async (fn, data) => fn(data, {
        querySelectorAll: () => [{ textContent: 'Schedule', getAttribute: () => '/admin/scheduleview/', getClientRects: () => [{}], closest: () => null }],
      }, { origin: 'https://ibos.id', pathname: '/admin' }) }),
      finish: async (options) => { assert.deepEqual(options, { keep: [] }); finished = true; },
      handOff: async () => { throw new Error('unexpected handoff'); },
    }), { log: (value) => { line = value; } });
    return { stdout: line, stderr: '' };
  };
  assert.deepEqual((await listIbosAdminSections(execute)).sections, [{ label: 'Schedule', path: '/admin/scheduleview/' }]);
  assert.equal(finished, true);
});

test('trip rejects hidden inputs and detects field replacement after events', () => {
  const f = formFixture();
  f.fields.date.type = 'hidden';
  assert.equal(prepareTripPage({ ...input, time: '07:25:00' }, f.document, location).status, 'layout');
  const g = formFixture();
  g.fields.route.dispatchEvent = () => { g.fields.date = { ...g.fields.date }; return true; };
  assert.equal(prepareTripPage({ ...input, time: '07:25:00' }, g.document, location).status, 'verify');
});
