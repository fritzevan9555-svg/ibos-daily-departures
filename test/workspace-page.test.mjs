import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { ibosWorkspacePage } from '../src/ibos-workspace-page.mjs';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const loc = new URL('https://ibos.id/admin/reports/?page=1');

class Element {
  constructor(tag, attrs = {}, children = [], text = '') {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attrs };
    this.children = [];
    this.parentElement = null;
    this._text = text;
    this.value = attrs.value ?? '';
    this.name = attrs.name ?? '';
    this.type = attrs.type ?? (tag === 'input' ? 'text' : '');
    this.disabled = 'disabled' in attrs;
    this.hidden = 'hidden' in attrs;
    this.required = 'required' in attrs;
    this.multiple = 'multiple' in attrs;
    this.checked = 'checked' in attrs;
    this.isConnected = true;
    this.events = [];
    this.classList = { contains: (name) => (this.attributes.class || '').split(/\s+/).includes(name) };
    for (const child of children) this.append(child);
  }
  append(child) { child.parentElement = this; this.children.push(child); }
  get childNodes() { return [{ nodeType: 3, textContent: this._text }, ...this.children]; }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this._text = value; this.children = []; }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? String(this.attributes[name]) : null; }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  get method() { return this.getAttribute('method') || 'get'; }
  get action() { return new URL(this.getAttribute('action') || '', loc).href; }
  get target() { return this.getAttribute('target') || ''; }
  get options() { return this.querySelectorAll('option'); }
  get label() { return this.getAttribute('label') || this.textContent; }
  get selected() { return this._selected ?? this.hasAttribute('selected'); }
  set selected(value) { this._selected = value; }
  get elements() { return this.querySelectorAll('input, select, textarea, button'); }
  get form() { return this.closest('form'); }
  get labels() { return this._labels || []; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  dispatchEvent(event) { this.events.push(event.type); this.onEvent?.(event); return true; }
  click() { throw new Error('The page function must never click'); }
  matches(selector) {
    return selector.split(',').some((part) => {
      part = part.trim();
      if (!part) return false;
      if (part === ':disabled') return this.disabled || !!this.closest('fieldset[disabled]');
      if (part.includes(' ')) {
        const i = part.lastIndexOf(' ');
        return this.matches(part.slice(i + 1)) && !!this.parentElement?.closest(part.slice(0, i));
      }
      const tag = part.match(/^[\w-]+/);
      if (tag && this.tagName !== tag[0].toUpperCase()) return false;
      for (const match of part.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(match[1])) return false;
      for (const match of part.matchAll(/\[([^\]=]+)(?:=["']?([^\]"']+)["']?)?\]/g)) {
        if (!this.hasAttribute(match[1]) || (match[2] !== undefined && this.getAttribute(match[1]) !== match[2])) return false;
      }
      return true;
    });
  }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => { for (const child of node.children) { if (child.matches(selector)) found.push(child); visit(child); } };
    visit(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const el = (tag, attrs, children, text) => new Element(tag, attrs, children, text);

function fixture() {
  const toggle = el('button', { class: 'dropdown-toggle' }, [], 'Operator Example');
  const logout = el('a', { href: '/admin/logout/', hidden: '' }, [], 'Log out');
  const nav = el('nav', {}, [el('div', { class: 'btn-group' }, [toggle, logout])]);
  const title = el('h1', {}, [], 'Departure report');
  const name = el('input', { name: 'route_name', value: 'North' });
  name._labels = [el('label', {}, [], 'Route name')];
  const select = el('select', { name: 'route' }, [
    el('option', { value: 'ROUTE_BACKING_ID_NORTH', selected: '' }, [], 'North'),
    el('option', { value: 'ROUTE_BACKING_ID_SOUTH' }, [], 'South'),
    el('option', { value: '3', hidden: '' }, [], 'Unrendered choice'),
  ]);
  select._labels = [el('label', {}, [], 'Route')];
  Object.defineProperty(select, 'value', { configurable: true, get() { return this.options.find((o) => o.selected)?.value || ''; } });
  const checkbox = el('input', { type: 'checkbox', name: 'active', checked: '' });
  checkbox._labels = [el('label', {}, [], 'Active')];
  const submit = el('button', { type: 'submit' }, [], 'Save');
  const disabled = el('button', { disabled: '' }, [], 'Unavailable');
  const custom = el('div', { role: 'button', tabindex: '0' }, [], 'Expand details');
  const link = el('a', { href: '/admin/reports/detail/?id=42' }, [], 'Details');
  const foreign = el('a', { href: 'https://example.test/' }, [], 'Foreign');
  const blank = el('a', { href: '/admin/reports/', target: '_blank' }, [], 'New tab');
  const hidden = el('input', { type: 'hidden', name: 'csrf_token', value: 'CSRF_SECRET_VALUE' });
  const token = el('input', { name: 'access_token', value: 'VISIBLE_SECRET_VALUE' });
  token._labels = [el('label', {}, [], 'Access token')];
  const form = el('form', {}, [name, select, checkbox, token, hidden, submit, disabled]);
  const table = el('table', {}, [
    el('thead', {}, [el('tr', {}, [el('th', {}, [], 'Route'), el('th', {}, [], 'Access token')])]),
    el('tbody', {}, [el('tr', {}, [el('td', {}, [], 'Harbor'), el('td', {}, [], 'TABLE_SECRET_VALUE')])]),
  ]);
  const main = el('main', {}, [title, el('p', {}, [], 'Report ready'), table, form, custom, link, foreign, blank]);
  const doc = el('document', {}, [nav, main]);
  doc.title = 'Reports';
  doc.defaultView = { getComputedStyle: (node) => ({ display: node.hidden ? 'none' : 'block', visibility: 'visible', opacity: '1' }) };
  doc.defaultView.top = doc.defaultView;
  doc.defaultView.self = doc.defaultView;
  doc.documentElement = doc;
  doc.body = doc;
  return { doc, main, toggle, logout, name, select, checkbox, token, hidden, submit, disabled, custom, link, foreign, blank };
}
const run = (f, phase, extra = {}, location = loc) => ibosWorkspacePage({ phase, ...extra }, f.doc, location);
const find = (view, label) => view.controls.find((control) => control.label === label);
const request = (view, label, operation, value) => ({ revision: view.revision, controlId: find(view, label).id, operation, ...(value === undefined ? {} : { value }) });

test('the iBOS dropdown no-op link is actionable and other script links are omitted', async () => {
  const f = fixture();
  f.main.append(el('a', { href: 'javascript:void(0)', 'data-toggle': 'dropdown' }, [], 'With selected'));
  f.main.append(el('a', { href: 'javascript:void(1)', 'data-toggle': 'dropdown' }, [], 'Unsupported link'));
  const view = await run(f, 'inspect');
  assert.ok(find(view, 'With selected'));
  assert.ok(!find(view, 'Unsupported link'));
  assert.equal((await run(f, 'preview', request(view, 'With selected', 'click'))).status, 'ok');
});

test('implicit form submission cannot select a foreign submit override', async () => {
  const f = fixture();
  f.submit.setAttribute('formaction', 'https://example.test/');
  const view = await run(f, 'inspect');
  assert.ok(find(view, 'Route name'));
  assert.notEqual((await run(f, 'preview', request(view, 'Route name', 'press', 'Enter'))).status, 'ok');
});

test('identity uses the rendered account toggle and works with a collapsed logout item', async () => {
  const f = fixture();
  const admin = new URL('https://ibos.id/admin/');
  assert.deepEqual(await run(f, 'identity', {}, admin), { status: 'ok', account: 'Operator Example' });
  assert.notEqual((await run(f, 'identity', {}, new URL('https://ibos.id/'))).status, 'ok');
  assert.notEqual((await run(f, 'identity')).status, 'ok');
  assert.notEqual((await run(f, 'identity', {}, new URL('https://other.test/admin/'))).status, 'ok');
  f.toggle.parentElement.append(el('button', { class: 'dropdown-toggle' }, [], 'Second operator'));
  assert.notEqual((await run(f, 'identity', {}, admin)).status, 'ok');
  f.toggle.parentElement.children.pop();
  f.toggle.textContent = '   ';
  assert.notEqual((await run(f, 'identity', {}, admin)).status, 'ok');
  const framed = fixture();
  framed.doc.defaultView.top = {};
  assert.notEqual((await run(framed, 'identity', {}, admin)).status, 'ok');
});

test('inspect is self-contained after serialization and describes rendered content and controls', async () => {
  const f = fixture();
  const serialized = Function(`return (${ibosWorkspacePage.toString()})`)();
  const view = await serialized({ phase: 'inspect' }, f.doc, loc);
  assert.equal(view.status, 'ok');
  assert.equal(view.path, loc.pathname);
  assert.match(view.revision, /^[a-f0-9]{64}$/);
  assert.match(view.text, /Departure report/);
  assert.match(view.text, /Report ready/);
  assert.match(view.text, /Harbor/);
  assert.ok(view.text.length <= 8000);
  assert.equal(find(view, 'Route name').kind, 'field');
  assert.equal(find(view, 'Route name').current, 'North');
  assert.equal(find(view, 'Active').current, true);
  assert.ok(find(view, 'Expand details'));
  assert.ok(find(view, 'Details'));
  assert.ok(!find(view, 'Unavailable'));
  assert.ok(!find(view, 'Foreign'));
  assert.ok(!find(view, 'New tab'));
  assert.ok(!find(view, 'Log out'));
  assert.doesNotMatch(JSON.stringify(view), /CSRF_SECRET_VALUE|VISIBLE_SECRET_VALUE|TABLE_SECRET_VALUE|Unrendered choice|ROUTE_BACKING_ID|page=1/);
  assert.deepEqual(find(view, 'Route').options, ['North', 'South']);
});

test('preview and mark bind an action to its revision and fingerprint without acting', async () => {
  const f = fixture();
  const view = await run(f, 'inspect');
  const action = request(view, 'Route name', 'fill', 'South');
  const preview = await run(f, 'preview', action);
  assert.equal(preview.status, 'ok');
  assert.equal(preview.target, 'Route name');
  assert.equal(preview.changes[0].to, 'South');
  assert.match(preview.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(f.name.value, 'North');
  assert.deepEqual(f.name.events, []);
  assert.equal(f.name.getAttribute('data-ibos-workspace-control'), null);
  const marker = 'a1b2c3d4e5f67890';
  const mark = await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker });
  assert.equal(mark.status, 'ok');
  assert.equal(f.name.getAttribute('data-ibos-workspace-control'), marker);
  assert.equal(f.submit.getAttribute('data-ibos-workspace-control'), null);
  assert.equal(f.name.value, 'North');
  assert.deepEqual(f.name.events, []);
});

test('stale values, changed link destinations, and wrong approval do not mark', async () => {
  const f = fixture();
  let view = await run(f, 'inspect');
  let action = request(view, 'Route name', 'fill', 'South');
  let preview = await run(f, 'preview', action);
  assert.notEqual((await run(f, 'mark', { ...action, value: 'West', expectedFingerprint: preview.fingerprint, marker: '1234567890abcdef' })).status, 'ok');
  f.toggle.textContent = 'Different operator';
  assert.notEqual((await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker: '1234567890abcdef' })).status, 'ok');
  f.toggle.textContent = 'Operator Example';
  f.name.value = 'Changed elsewhere';
  assert.notEqual((await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker: '1234567890abcdef' })).status, 'ok');
  assert.equal(f.name.getAttribute('data-ibos-workspace-control'), null);
  view = await run(f, 'inspect');
  action = request(view, 'Details', 'click');
  preview = await run(f, 'preview', action);
  f.link.setAttribute('href', '/admin/reports/detail/?id=99');
  assert.notEqual((await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker: '1234567890abcdef' })).status, 'ok');
  assert.equal(f.link.getAttribute('data-ibos-workspace-control'), null);
});

test('only rendered unique select labels, supported keys and valid marker are approved', async () => {
  const f = fixture();
  const view = await run(f, 'inspect');
  const choice = request(view, 'Route', 'select', 'South');
  const preview = await run(f, 'preview', choice);
  assert.equal(preview.status, 'ok');
  assert.equal(preview.changes[0].to, 'South');
  assert.notEqual((await run(f, 'preview', request(view, 'Route', 'select', 'Unrendered choice'))).status, 'ok');
  assert.notEqual((await run(f, 'preview', request(view, 'Route', 'select', 'ROUTE_BACKING_ID_SOUTH'))).status, 'ok');
  assert.notEqual((await run(f, 'preview', request(view, 'Route', 'press', 'F12'))).status, 'ok');
  assert.equal((await run(f, 'preview', request(view, 'Expand details', 'press', 'Enter'))).status, 'ok');
  assert.notEqual((await run(f, 'mark', { ...choice, expectedFingerprint: preview.fingerprint, marker: 'bad marker' })).status, 'ok');
  assert.equal(f.select.getAttribute('data-ibos-workspace-control'), null);
});

test('marker conflicts are handled without leaving two matching targets', async () => {
  const f = fixture();
  const view = await run(f, 'inspect');
  const action = request(view, 'Save', 'click');
  const preview = await run(f, 'preview', action);
  const marker = '0123456789abcdef';
  f.custom.setAttribute('data-ibos-workspace-control', marker);
  const result = await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker });
  const matching = f.doc.querySelectorAll('[data-ibos-workspace-control]').filter((node) => node.getAttribute('data-ibos-workspace-control') === marker);
  if (result.status === 'ok') assert.deepEqual(matching, [f.submit]);
  else assert.equal(f.submit.getAttribute('data-ibos-workspace-control'), null);
});

test('authentication, invalid pages and sensitive fields lead to safe responses', async () => {
  const f = fixture();
  assert.notEqual((await run(f, 'inspect', {}, new URL('https://evil.test/admin/'))).status, 'ok');
  for (const path of ['/login/', '/%61uth/', '/admin/credentials', '/admin/%252flogin', '//outside.test/', '/mfa']) {
    assert.notEqual((await run(f, 'inspect', {}, new URL('https://ibos.id' + path))).status, 'ok', path);
  }
  const password = el('input', { type: 'password', value: 'AUTH_SECRET_VALUE' });
  f.main.append(password);
  const response = await run(f, 'inspect');
  assert.equal(response.status, 'handoff');
  assert.doesNotMatch(JSON.stringify(response), /AUTH_SECRET_VALUE/);
});

test('mutation during asynchronous approval hashing is rejected', async () => {
  const f = fixture();
  const view = await run(f, 'inspect');
  const action = request(view, 'Details', 'click');
  const pending = run(f, 'preview', action);
  f.link.setAttribute('href', '/admin/reports/detail/?id=99');
  const result = await pending;
  assert.notEqual(result.status, 'ok');
  assert.equal(f.link.getAttribute('data-ibos-workspace-control'), null);
});

test('hidden input values and script text are never read', async () => {
  const f = fixture();
  const key = el('input', { name: 'reference' });
  key._labels = [el('label', {}, [], 'API key')];
  f.main.append(key);
  let hiddenReads = 0;
  let scriptReads = 0;
  Object.defineProperty(f.hidden, 'value', { get() { hiddenReads++; throw new Error('hidden value read'); } });
  Object.defineProperty(key, 'value', { get() { hiddenReads++; throw new Error('sensitive value read'); } });
  const script = el('script');
  Object.defineProperty(script, 'textContent', { get() { scriptReads++; throw new Error('script text read'); } });
  f.main.append(script);
  const result = await run(f, 'inspect');
  assert.equal(result.status, 'ok');
  assert.equal(hiddenReads, 0);
  assert.equal(scriptReads, 0);
});

test('front account identity and pages without an account marker', async () => {
  const f = fixture();
  f.logout.setAttribute('href', '/logout');
  f.logout.parentElement.setAttribute('class', 'dropdown');
  assert.deepEqual(await run(f, 'identity', {}, new URL('https://ibos.id/')), { status: 'ok', account: 'Operator Example' });
  f.logout.parentElement.children = [f.toggle];
  const result = await run(f, 'inspect');
  assert.equal(result.status, 'ok');
  assert.equal(result.account, undefined);
});

test('check, picker click, duplicate choices and incorrect fingerprints', async () => {
  const f = fixture();
  const picker = el('span', { role: 'combobox', tabindex: '0', 'aria-label': 'Choose destination' });
  f.main.append(picker);
  let view = await run(f, 'inspect');
  const check = request(view, 'Active', 'check', false);
  const checkPreview = await run(f, 'preview', check);
  assert.equal(checkPreview.status, 'ok');
  assert.equal(checkPreview.changes[0].to, false);
  assert.equal(f.checkbox.checked, true);
  assert.equal((await run(f, 'preview', request(view, 'Choose destination', 'click'))).status, 'ok');
  assert.notEqual((await run(f, 'mark', { ...check, expectedFingerprint: '0'.repeat(64), marker: '1234567890abcdef' })).status, 'ok');
  assert.equal(f.checkbox.getAttribute('data-ibos-workspace-control'), null);
  f.select.append(el('option', { value: '4' }, [], 'South'));
  view = await run(f, 'inspect');
  assert.notEqual((await run(f, 'preview', request(view, 'Route', 'select', 'South'))).status, 'ok');
});

test('visible login OTP form requires handoff', async () => {
  const f = fixture();
  const otp = el('input', { name: 'otp', autocomplete: 'one-time-code', value: '123456' });
  otp._labels = [el('label', {}, [], 'Login verification code')];
  f.main.append(el('form', {}, [otp, el('button', {}, [], 'Verify login')]));
  const result = await run(f, 'inspect');
  assert.equal(result.status, 'handoff');
  assert.doesNotMatch(JSON.stringify(result), /123456/);
});


test('inspection bounds text and control count and IDs remain deterministic', async () => {
  const f = fixture();
  f.main.append(el('p', {}, [], 'Long rendered text '.repeat(1200)));
  for (let i = 0; i < 150; i++) f.main.append(el('button', {}, [], `Action ${i}`));
  const first = await run(f, 'inspect');
  const second = await run(f, 'inspect');
  assert.equal(first.status, 'ok');
  assert.ok(first.text.length <= 8000);
  assert.equal(first.controls.length, 120);
  assert.equal(first.revision, second.revision);
  assert.deepEqual(first.controls.map(({ id, label }) => ({ id, label })), second.controls.map(({ id, label }) => ({ id, label })));
  assert.deepEqual(first.controls.map(({ id }) => id), first.controls.map((_, i) => `c${i + 1}`));
});

test('approved click marks the selected control and never clicks it', async () => {
  const f = fixture();
  const view = await run(f, 'inspect');
  const action = request(view, 'Save', 'click');
  const preview = await run(f, 'preview', action);
  assert.equal(preview.status, 'ok');
  const marker = '0123456789abcdef';
  const result = await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker });
  assert.equal(result.status, 'ok');
  assert.equal(f.submit.getAttribute('data-ibos-workspace-control'), marker);
  assert.deepEqual(f.submit.events, []);
});

test('report regions stay readable while sensitive table controls and plaintext are withheld', async () => {
  const f = fixture();
  const region = el('div', { role: 'region', 'aria-label': 'Report region' }, [el('p', {}, [], 'Regional report details')]);
  f.main.append(region);
  f.main.append(el('p', {}, [], 'Access token: PLAINTEXT_PRIVATE'));
  f.main.append(el('p', {}, [el('b', {}, [], 'API key:'), el('span', {}, [], 'INLINE_PRIVATE')]));
  f.main.append(el('table', {}, [
    el('tr', {}, [el('th', {}, [], 'Session key'), el('td', {}, [], 'ROW_PRIVATE')]),
  ]));
  const cell = f.main.querySelectorAll('td')[1];
  cell.append(el('button', {}, [], 'Reveal private cell'));
  const input = el('input', { name: 'ordinary', value: 'CELL_PRIVATE' });
  input._labels = [el('label', {}, [], 'Cell value')];
  cell.append(input);
  const view = await run(f, 'inspect');
  assert.equal(view.status, 'ok');
  assert.match(view.text, /Regional report details/);
  assert.ok(!find(view, 'Report region'));
  assert.ok(!find(view, 'Reveal private cell'));
  assert.ok(!find(view, 'Cell value'));
  assert.doesNotMatch(JSON.stringify(view), /PLAINTEXT_PRIVATE|CELL_PRIVATE|INLINE_PRIVATE|ROW_PRIVATE/);
});

test('hidden select2 backing control is omitted while rendered picker and option remain actionable', async () => {
  const f = fixture();
  f.select.setAttribute('class', 'select2-offscreen');
  const picker = el('span', { role: 'combobox', 'aria-label': 'Destination picker' });
  const option = el('div', { role: 'option' }, [], 'Visible destination');
  f.main.append(picker);
  f.main.append(option);
  const view = await run(f, 'inspect');
  assert.equal(view.status, 'ok');
  assert.ok(!find(view, 'Route'));
  assert.ok(find(view, 'Destination picker'));
  assert.ok(find(view, 'Visible destination'));
  const preview = await run(f, 'preview', request(view, 'Visible destination', 'click'));
  assert.equal(preview.status, 'ok');
});

test('editable notes, a date picker and normal form fields support only appropriate actions', async () => {
  const f = fixture();
  f.main.append(el('div', { contenteditable: '', 'aria-label': 'Notes' }, [], 'Current notes'));
  f.main.append(el('input', { type: 'date', name: 'departure' }));
  f.main.append(el('div', { inert: '' }, [el('button', {}, [], 'Inactive')]));
  const view = await run(f, 'inspect');
  assert.ok(!find(view, 'Inactive'));
  assert.equal(find(view, 'Notes').current, 'Current notes');
  assert.equal((await run(f, 'preview', request(view, 'Notes', 'fill', 'Revised'))).status, 'ok');
  assert.equal((await run(f, 'preview', request(view, 'departure', 'click'))).status, 'ok');
  assert.equal((await run(f, 'preview', request(view, 'Details', 'fill', 'Unsafe'))).status, 'field');
  assert.equal((await run(f, 'preview', request(view, 'Save', 'click', 'unexpected'))).status, 'field');
});

test('visible username sign-in form hands off even without a password input', async () => {
  const f = fixture();
  const username = el('input', { name: 'username' });
  username._labels = [el('label', {}, [], 'Username')];
  f.main.append(el('form', { action: '/login' }, [username, el('button', {}, [], 'Sign in')]));
  assert.equal((await run(f, 'inspect')).status, 'handoff');
});

for (const mutation of ['value', 'id', 'long']) {
  test(`approval detects changed ${mutation} state`, async () => {
    const f = fixture();
    const radio = el('input', { type: 'radio', name: 'destination', id: 'route-a', value: 'radio-a' });
    radio._labels = [el('label', {}, [], 'Destination A')];
    f.main.append(radio);
    f.name.value = 'x'.repeat(2100) + 'before';
    const view = await run(f, 'inspect');
    assert.equal(view.status, 'ok');
    const action = mutation === 'long' ? request(view, 'Route name', 'fill', 'New name') : request(view, 'Destination A', 'check', true);
    const preview = await run(f, 'preview', action);
    assert.equal(preview.status, 'ok');
    if (mutation === 'value') radio.value = 'radio-b';
    if (mutation === 'id') radio.setAttribute('id', 'route-b');
    if (mutation === 'long') f.name.value = 'x'.repeat(2100) + 'after';
    assert.notEqual((await run(f, 'mark', { ...action, expectedFingerprint: preview.fingerprint, marker: '0123456789abcdef' })).status, 'ok', mutation);
    assert.equal((mutation === 'long' ? f.name : radio).getAttribute('data-ibos-workspace-control'), null);
  });
}

test('visible file controls expose accept without reading file values and bind uploads to control state', async () => {
  const f = fixture();
  const file = el('input', { type: 'file', name: 'attachment', accept: '.pdf,image/png' });
  file._labels = [el('label', {}, [], 'Attachment')];
  Object.defineProperty(file, 'value', { get() { throw Error('file value must not be read'); } });
  f.main.append(file);
  f.main.append(el('input', { type: 'file', hidden: '', name: 'hidden_file' }));
  f.main.append(el('input', { type: 'file', webkitdirectory: '', name: 'folder' }));
  f.main.append(el('input', { type: 'file', name: 'credential_file' }));
  f.main.append(el('input', { type: 'file', disabled: '', name: 'disabled_file' }));
  f.main.append(el('div', { role: 'button', type: 'file' }, [], 'Custom picker'));
  const view = await run(f, 'inspect');
  assert.equal(view.status, 'ok');
  assert.deepEqual(find(view, 'Attachment'), { id: find(view, 'Attachment').id, label: 'Attachment', kind: 'file', accept: '.pdf,image/png' });
  assert.deepEqual(view.controls.filter(control => control.kind === 'file').map(control => control.label), ['Attachment']);
  assert.equal((await run(f, 'preview', request(view, 'Custom picker', 'upload'))).status, 'field');
  const upload = request(view, 'Attachment', 'upload');
  const preview = await run(f, 'preview', upload);
  assert.equal(preview.status, 'ok');
  assert.deepEqual(preview.changes, [{ label: 'Attachment', to: 'upload' }]);
  for (const operation of ['click', 'press', 'fill', 'export']) {
    assert.equal((await run(f, 'preview', request(view, 'Attachment', operation, operation === 'press' ? 'Enter' : operation === 'fill' ? 'text' : undefined))).status, 'field');
  }
  file.setAttribute('accept', '.txt');
  assert.equal((await run(f, 'mark', { ...upload, expectedFingerprint: preview.fingerprint, marker: '0123456789abcdef' })).status, 'changed');
  assert.equal(file.getAttribute('data-ibos-workspace-control'), null);
  file.setAttribute('accept', '.pdf,image/png');
  const marked = await run(f, 'mark', { ...upload, expectedFingerprint: preview.fingerprint, marker: '0123456789abcdef' });
  assert.equal(marked.kind, 'file');
  assert.equal(file.getAttribute('data-ibos-workspace-control'), '0123456789abcdef');
});

test('exports use visible actionable controls and same-origin blob links', async () => {
  const f = fixture();
  f.main.append(el('a', { href: 'blob:https://ibos.id/1234' }, [], 'Blob report'));
  f.main.append(el('a', { href: 'blob:https://other.test/1234' }, [], 'Foreign blob'));
  const view = await run(f, 'inspect');
  assert.ok(find(view, 'Blob report'));
  assert.ok(!find(view, 'Foreign blob'));
  assert.equal((await run(f, 'preview', request(view, 'Blob report', 'export'))).status, 'ok');
  assert.equal((await run(f, 'preview', request(view, 'Blob report', 'click'))).status, 'field');
  assert.equal((await run(f, 'preview', request(view, 'Save', 'export'))).status, 'ok');
  assert.equal((await run(f, 'preview', request(view, 'Route name', 'export'))).status, 'field');
  assert.equal((await run(f, 'preview', request(view, 'Save', 'upload'))).status, 'field');
});
