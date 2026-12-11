import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { ibosFormPage } from '../src/ibos-form-page.mjs';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const section = '/admin/schedule_view/';
const listLocation = new URL(`https://ibos.id${section}`);
const editLocation = new URL(`https://ibos.id${section}edit/?id=42&url=${encodeURIComponent(section)}`);

// The double implements the DOM operations exercised by the adapter without a browser.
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
  get action() { return new URL(this.getAttribute('action') || '', editLocation).href; }
  get target() { return this.getAttribute('target') || ''; }
  get options() { return this.querySelectorAll('option'); }
  get selectedOptions() { return this.options.filter((option) => option.selected); }
  get label() { return this.getAttribute('label') || this.textContent; }
  get selected() { return this._selected ?? this.hasAttribute('selected'); }
  set selected(value) { this._selected = value; }
  get elements() { return this.querySelectorAll('input, select, textarea, button'); }
  get form() { return this.closest('form'); }
  get labels() { return this._labels || []; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  checkValidity() { return this.valid !== false; }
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
function fixture({ list = false, success = '', error = '', sensitive = false } = {}) {
  const account = el('a', { class: 'dropdown-toggle' }, [], '  Operator   Example  ');
  const logout = el('a', { href: '/admin/logout/' }, [], 'Log out');
  const nav = el('nav', {}, [el('div', { class: 'btn-group' }, [account, logout])]);
  const save = el('input', { type: 'submit', value: 'Save', class: 'btn btn-primary' });
  const secondary = el('input', { type: 'submit', value: 'Save and continue editing', class: 'btn btn-primary' });
  const name = el('input', { name: 'name', type: 'text', value: 'Old name', required: '' });
  name._labels = [el('label', {}, [], 'Name')];
  const select = el('select', { name: 'route' }, [
    el('option', { value: '1', selected: '' }, [], 'North'),
    el('option', { value: '2' }, [], 'South'),
  ]);
  select._labels = [el('label', {}, [], 'Route')];
  // Model single-select value and option selected state as browser DOM does.
  Object.defineProperty(select, 'value', { configurable: true, get() { return this.options.find((o) => o.selected)?.value || ''; }, set(value) { for (const option of this.options) option.selected = option.value === value; } });
  const csrf = el('input', { type: 'hidden', name: 'csrf_token', value: 'csrf-DO-NOT-EXPOSE' });
  const password = el('input', { type: 'password', name: 'password', value: 'password-DO-NOT-EXPOSE' });
  const form = el('form', { class: 'admin-form form-horizontal', method: 'post', action: `${section}edit/?id=42&url=${encodeURIComponent(section)}` }, [name, select, csrf, ...(sensitive ? [password] : []), save, secondary]);
  const edit = el('a', { class: 'icon', title: 'Edit Record', href: `${section}edit/?id=42&url=${encodeURIComponent(section)}` });
  const delId = el('input', { type: 'hidden', name: 'id', value: '42' });
  const delUrl = el('input', { type: 'hidden', name: 'url', value: section });
  const delButton = el('button', { type: 'submit', title: 'Delete record', onclick: "return faHelpers.safeConfirm('Are you sure you want to delete this record?');" });
  const deleteForm = el('form', { class: 'icon', method: 'post', action: `${section}delete/` }, [delId, delUrl, delButton]);
  const row = el('tr', {}, [el('td', {}, [edit, deleteForm]), el('td', {}, [], 'Visible row name')]);
  const table = el('table', { class: 'model-list' }, [el('tbody', {}, [row])]);
  const create = el('a', { href: `${section}new/?url=${encodeURIComponent(section)}`, title: 'Create New Record' }, [], 'Create');
  const tabs = el('div', { class: 'nav-tabs' }, [create]);
  const alerts = [];
  if (success) alerts.push(el('div', { class: 'alert alert-success' }, [], success));
  if (error) alerts.push(el('div', { class: 'alert alert-danger' }, [], error));
  const doc = el('document', {}, [nav, tabs, ...(list ? [table] : [form]), ...alerts]);
  doc.title = 'Schedules';
  return { doc, account, form, name, select, csrf, password, save, secondary, edit, create, deleteForm, delButton, delId, row };
}
const input = (phase, extra = {}) => ({ phase, section, operation: 'edit', recordId: '42', fields: [{ name: 'name', value: 'New name' }], ...extra });
const run = (data, f, loc = editLocation) => ibosFormPage(data, f.doc, loc);

test('function survives serialization and refuses foreign origins and missing DOM', async () => {
  const copy = Function(`return (${ibosFormPage.toString()})`)();
  const f = fixture();
  assert.notEqual((await copy(input('inspect'))).status, 'ok');
  assert.notEqual((await copy(input('inspect'), f.doc, new URL('https://example.test/admin/schedule_view/edit/?id=42'))).status, 'ok');
  assert.notEqual((await copy(input('inspect'), {}, editLocation)).status, 'ok');
  assert.equal((await copy(input('preview'), f.doc, editLocation)).status, 'ok');
});

test('list and target use visible exact links and delete form', async () => {
  const f = fixture({ list: true });
  f.row.parentElement.append(el('tr', {}, [el('td', {}, [], 'Read-only row')]));
  f.row.parentElement.append(el('tr', {}, [el('td', { colspan: '2' }, [], 'Empty table message')]));
  const result = await run(input('list'), f, listLocation);
  assert.equal(result.status, 'ok');
  assert.equal(result.account, 'Operator Example');
  assert.equal(result.canCreate, true);
  assert.deepEqual(result.rows.map(({ recordId, canEdit, canDelete }) => ({ recordId, canEdit, canDelete })), [
    { recordId: '42', canEdit: true, canDelete: true },
    { recordId: null, canEdit: false, canDelete: false },
  ]);
  assert.equal(result.rows[1].summary, 'Read-only row');
  assert.match(JSON.stringify(result.rows), /Visible row name/);
  assert.deepEqual(await run(input('target'), f, listLocation), { status: 'ok', url: editLocation.href });
  assert.equal((await run(input('target', { operation: 'delete' }), f, listLocation)).status, 'ok');
  assert.equal((await run(input('target', { operation: 'create', recordId: undefined }), f, listLocation)).status, 'ok');
  f.edit.setAttribute('href', 'https://evil.test/admin/schedule_view/edit/?id=42');
  assert.notEqual((await run(input('target'), f, listLocation)).status, 'ok');
  assert.notEqual((await run(input('target', { recordId: '999' }), f, listLocation)).status, 'ok');
});

test('inspect and preview reveal labels only, then commit marks exact Save without clicking', async () => {
  const f = fixture();
  const inspected = await run(input('inspect'), f);
  assert.equal(inspected.status, 'ok');
  assert.ok(inspected.fields.some((field) => field.name === 'route' && field.options.includes('South')));
  const serialized = JSON.stringify(inspected);
  assert.doesNotMatch(serialized, /csrf-DO-NOT-EXPOSE|password-DO-NOT-EXPOSE|"password"/);
  const req = input('preview', { fields: [{ name: 'name', value: 'New name' }, { name: 'route', value: 'South' }] });
  const preview = await run(req, f);
  assert.equal(preview.status, 'ok');
  assert.match(JSON.stringify(preview.changes), /South/);
  assert.doesNotMatch(JSON.stringify(preview), /csrf-DO-NOT-EXPOSE|password-DO-NOT-EXPOSE/);
  assert.equal(f.name.value, 'Old name');
  assert.deepEqual(f.name.events, []);
  const committed = await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f);
  assert.equal(committed.status, 'ok');
  assert.equal(f.name.value, 'New name');
  assert.equal(f.select.value, '2');
  assert.equal(f.csrf.value, 'csrf-DO-NOT-EXPOSE');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), 'yes');
  assert.equal(f.secondary.getAttribute('data-ibos-confirmed-submit'), null);
  assert.deepEqual(f.name.events, ['input', 'change']);
});

test('stale approval, mismatched select label and invalid controls never leave a submit marker', async () => {
  const f = fixture();
  const preview = await run(input('preview'), f);
  assert.equal(preview.status, 'ok');
  f.name.value = 'Changed elsewhere';
  f.save.setAttribute('data-ibos-confirmed-submit', 'yes');
  assert.notEqual((await run(input('commit', { expectedFingerprint: preview.fingerprint }), f)).status, 'ok');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
  assert.deepEqual(f.name.events, []);
  const choice = await run(input('preview', { fields: [{ name: 'route', value: 'Missing' }] }), f);
  assert.notEqual(choice.status, 'ok');
  const fresh = await run(input('preview'), f);
  f.form.valid = false;
  assert.notEqual((await run(input('commit', { expectedFingerprint: fresh.fingerprint }), f)).status, 'ok');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
});

test('delete preview binds identity and row contents and retains native confirmation', async () => {
  const f = fixture({ list: true });
  const req = input('preview', { operation: 'delete', fields: undefined });
  const preview = await run(req, f, listLocation);
  assert.equal(preview.status, 'ok');
  assert.match(JSON.stringify(preview), /Visible row name/);
  f.account.textContent = 'Different operator';
  assert.notEqual((await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f, listLocation)).status, 'ok');
  assert.equal(f.delButton.getAttribute('data-ibos-confirmed-submit'), null);
});

test('result requires an actual recognized success receipt and hides raw alert details', async () => {
  for (const message of ['', 'Welcome back', 'Record was successfully created', 'Record was successfully saved']) {
    const f = fixture({ list: true, success: message });
    const result = await run(input('result'), f, listLocation);
    if (message.endsWith('saved')) assert.equal(result.status, 'ok');
    else assert.notEqual(result.status, 'ok');
  }
  const bad = fixture({ list: true, error: 'Secret internal details' });
  const result = await run(input('result'), bad, listLocation);
  assert.notEqual(result.status, 'ok');
  assert.doesNotMatch(JSON.stringify(result), /Secret internal details/);
});


test('password-bearing forms and requested secret fields are rejected without disclosure', async () => {
  const f = fixture({ sensitive: true });
  for (const phase of ['inspect', 'preview', 'commit']) {
    const result = await run(input(phase, { fields: [{ name: 'password', value: 'guess' }] }), f);
    assert.doesNotMatch(JSON.stringify(result), /password-DO-NOT-EXPOSE|csrf-DO-NOT-EXPOSE/);
    if (phase !== 'inspect') assert.notEqual(result.status, 'ok');
  }
});

test('commit revokes its marker if change handlers alter untouched backing state', async () => {
  const f = fixture();
  const preview = await run(input('preview'), f);
  assert.equal(preview.status, 'ok');
  f.name.onEvent = () => { f.csrf.value = 'changed-by-handler'; };
  const result = await run(input('commit', { expectedFingerprint: preview.fingerprint }), f);
  assert.notEqual(result.status, 'ok');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
});


test('create and delete can be approved and mark the observed submit control', async () => {
  const create = fixture();
  const location = new URL(`https://ibos.id${section}new/?url=${encodeURIComponent(section)}`);
  create.form.setAttribute('action', `${section}new/?url=${encodeURIComponent(section)}`);
  const req = input('preview', { operation: 'create', recordId: undefined });
  const preview = await run(req, create, location);
  assert.equal(preview.status, 'ok');
  assert.equal((await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, create, location)).status, 'ok');
  assert.equal(create.save.getAttribute('data-ibos-confirmed-submit'), 'yes');
  const f = fixture({ list: true });
  const deletion = input('preview', { operation: 'delete', fields: undefined });
  const approved = await run(deletion, f, listLocation);
  assert.equal(approved.status, 'ok');
  assert.equal((await run({ ...deletion, phase: 'commit', expectedFingerprint: approved.fingerprint }, f, listLocation)).status, 'ok');
  assert.equal(f.delButton.getAttribute('data-ibos-confirmed-submit'), 'yes');
  assert.match(f.delButton.getAttribute('onclick'), /safeConfirm/);
});

test('unsafe link queries, redirects, form targets and submit overrides are refused', async () => {
  for (const href of [
    `${section}edit/?id=42&next=https://evil.test/`,
    `${section}edit/?id=42&url=https://evil.test/`,
    `${section}edit/?id=42&id=42`,
    `${section}delete/?id=42`,
  ]) {
    const f = fixture({ list: true });
    f.edit.setAttribute('href', href);
    assert.notEqual((await run(input('target'), f, listLocation)).status, 'ok');
  }
  for (const [element, attribute, value] of [
    ['form', 'target', '_blank'], ['form', 'action', 'https://evil.test/'],
    ['save', 'formaction', 'https://evil.test/'], ['save', 'formmethod', 'get'],
    ['save', 'formnovalidate', ''], ['save', 'formtarget', '_blank'],
  ]) {
    const f = fixture();
    f[element].setAttribute(attribute, value);
    assert.notEqual((await run(input('preview'), f)).status, 'ok', `${element}.${attribute}`);
  }
});

test('duplicate record IDs, option labels and option backing values are ambiguous', async () => {
  const f = fixture({ list: true });
  const secondEdit = el('a', { class: 'icon', title: 'Edit Record', href: `${section}edit/?id=42` });
  f.row.parentElement.append(el('tr', {}, [el('td', {}, [secondEdit]), el('td', {}, [], 'Other row')]));
  assert.notEqual((await run(input('target'), f, listLocation)).status, 'ok');
  for (const option of [el('option', { value: '3' }, [], 'South'), el('option', { value: '2' }, [], 'Another')]) {
    const form = fixture();
    form.select.append(option);
    assert.notEqual((await run(input('preview', { fields: [{ name: 'route', value: 'South' }] }), form)).status, 'ok');
  }
});

test('approval binds account, requested value and option backing values', async () => {
  for (const mutate of [
    (f) => { f.account.textContent = 'New operator'; },
    (f) => { f.select.options[1].value = 'changed-id'; },
  ]) {
    const f = fixture();
    const req = input('preview', { fields: [{ name: 'route', value: 'South' }] });
    const preview = await run(req, f);
    assert.equal(preview.status, 'ok');
    mutate(f);
    assert.notEqual((await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f)).status, 'ok');
    assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
  }
  const f = fixture();
  const preview = await run(input('preview'), f);
  assert.notEqual((await run(input('commit', { fields: [{ name: 'name', value: 'Another' }], expectedFingerprint: preview.fingerprint }), f)).status, 'ok');
});

test('checkboxes, multiple selects and select2 controls use visible option labels', async () => {
  const f = fixture();
  const check = el('input', { name: 'active', type: 'checkbox' });
  check._labels = [el('label', {}, [], 'Active')];
  const multi = el('select', { name: 'stops', multiple: '', class: 'select2-hidden-accessible' }, [
    el('option', { value: 'a', selected: '' }, [], 'First'), el('option', { value: 'b' }, [], 'Second'),
  ]);
  multi._labels = [el('label', {}, [], 'Stops')];
  const generated = el('input', { name: 'select2-search', class: 'select2-search__field' });
  f.form.append(check);
  f.form.append(multi);
  f.form.append(generated);
  const req = input('preview', { fields: [{ name: 'active', value: true }, { name: 'stops', value: ['First', 'Second'] }] });
  const inspected = await run(input('inspect'), f);
  assert.equal(inspected.status, 'ok');
  assert.ok(!inspected.fields.some((field) => field.name === 'select2-search'));
  const preview = await run(req, f);
  assert.equal(preview.status, 'ok');
  assert.equal((await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f)).status, 'ok');
  assert.equal(check.checked, true);
  assert.deepEqual(multi.selectedOptions.map((option) => option.label), ['First', 'Second']);
  assert.deepEqual(generated.events, []);
});

test('list summaries do not disclose hidden controls and account must be visible', async () => {
  const f = fixture({ list: true });
  f.row.children[1].append(el('input', { type: 'hidden', value: 'private-value', name: 'secret' }));
  f.row.children[1].append(el('textarea', {}, [], 'private textarea'));
  f.row.children[1].append(el('span', { hidden: '' }, [], 'private span'));
  f.row.children[1].append(el('select', {}, [el('option', {}, [], 'private option')]));
  const list = await run(input('list'), f, listLocation);
  assert.equal(list.rows[0].summary, 'Visible row name');
  assert.doesNotMatch(JSON.stringify(list), /private|secret/);
  f.account.hidden = true;
  assert.notEqual((await run(input('list'), f, listLocation)).status, 'ok');
  f.account.hidden = false;
  f.account.textContent = '';
  assert.notEqual((await run(input('list'), f, listLocation)).status, 'ok');
});

test('pagination follows only a visible next page in the same nested section', async () => {
  const f = fixture({ list: true });
  const nested = '/admin/ops-1/schedule_view/';
  const location = new URL(`https://ibos.id${nested}?page=2`);
  const link = el('a', { href: '?page=3' }, [], 'Next');
  f.doc.append(el('ul', { class: 'pagination' }, [link]));
  const request = { phase: 'list', section: nested };
  assert.equal((await run(request, f, location)).nextPage, 3);
  link.setAttribute('href', '/admin/settings/?page=3');
  assert.equal((await run(request, f, location)).nextPage, undefined);
  for (const query of ['?page=-1', '?page=2&page=3', '?url=/admin/', '?page=2#other']) {
    assert.equal((await run(request, f, new URL(query, location))).status, 'access');
  }
});

test('the visible navbar toggle can be a button, including when the logout menu is collapsed', async () => {
  const f = fixture();
  f.account.tagName = 'BUTTON';
  f.doc.querySelector('a[href="/admin/logout/"]').hidden = true;
  assert.equal((await run(input('inspect'), f)).account, 'Operator Example');
});

test('server defaults, hidden fields, unsafe fallbacks and submission behavior stay bound', async () => {
  for (const change of [
    (f) => { f.csrf.value = 'rotated'; },
    (f) => { f.select.value = '2'; },
    (f) => { f.form.setAttribute('action', `${section}edit/?id=42`); },
    (f) => { f.name.required = false; },
  ]) {
    const f = fixture();
    const preview = await run(input('preview'), f);
    assert.match(preview.fingerprint, /^[0-9a-f]{64}$/);
    change(f);
    assert.equal((await run(input('commit', { expectedFingerprint: preview.fingerprint }), f)).status, 'changed');
    assert.deepEqual(f.name.events, []);
    assert.equal(f.name.value, 'Old name');
  }
  for (const node of [
    el('input', { type: 'hidden', name: 'url', value: 'https://outside.test/' }),
    el('input', { type: 'hidden', name: '_method', value: 'DELETE' }),
    el('input', { type: 'file', name: 'upload' }),
    el('input', { type: 'submit', class: 'btn btn-primary', value: 'Save' }),
  ]) {
    const f = fixture();
    f.form.append(node);
    assert.notEqual((await run(input('preview'), f)).status, 'ok');
  }
});

test('delete approvals bind the full row and require the observed native confirmation', async () => {
  const f = fixture({ list: true });
  const req = input('preview', { operation: 'delete', fields: [] });
  f.row.children[1].textContent = 'x'.repeat(320);
  const preview = await run(req, f, listLocation);
  f.row.children[1].textContent += 'changed beyond the displayed summary';
  assert.equal((await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f, listLocation)).status, 'changed');
  f.delButton.removeAttribute('onclick');
  assert.notEqual((await run(req, f, listLocation)).status, 'ok');
  assert.equal(f.delButton.getAttribute('data-ibos-confirmed-submit'), null);
});

test('only a visible operation-specific alert counts, and validation errors take precedence', async () => {
  const f = fixture({ list: true, success: 'Data berhasil dihapus.' });
  const req = input('result', { operation: 'delete', fields: [] });
  const success = f.doc.querySelector('.alert-success');
  assert.equal((await run(req, f, listLocation)).status, 'ok');
  success.hidden = true;
  assert.equal((await run(req, f, listLocation)).status, 'unknown');
  success.hidden = false;
  f.doc.append(el('div', { class: 'has-error' }, [], 'Confidential server detail'));
  const result = await run(req, f, listLocation);
  assert.equal(result.status, 'invalid');
  assert.doesNotMatch(JSON.stringify(result), /Confidential/);
  f.account.hidden = true;
  assert.equal((await run(req, f, listLocation)).status, 'access');
});

test('date and time text controls round-trip exactly and no field can be replaced during changes', async () => {
  const f = fixture();
  const date = el('input', { name: 'date', type: 'text' });
  const time = el('input', { name: 'time', type: 'text' });
  f.form.append(date);
  f.form.append(time);
  const req = input('preview', { fields: [{ name: 'date', value: '2040-01-01' }, { name: 'time', value: '07:25:00' }] });
  const preview = await run(req, f);
  assert.deepEqual(preview.changes.map((change) => change.to), ['2040-01-01', '07:25:00']);
  time.onEvent = (event) => {
    if (event.type !== 'change') return;
    const replacement = el('input', { name: 'date', type: 'text', value: '2040-01-01' });
    replacement.parentElement = f.form;
    f.form.children[f.form.children.indexOf(date)] = replacement;
  };
  const result = await run({ ...req, phase: 'commit', expectedFingerprint: preview.fingerprint }, f);
  assert.equal(result.status, 'changed');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
});

test('hidden option labels and raw option IDs never appear in a preview', async () => {
  const f = fixture();
  const [old, next] = f.select.options;
  old.hidden = true;
  old.textContent = 'HIDDEN-LABEL';
  next.value = 'BACKING-ID';
  f.select.setAttribute('class', 'select2-offscreen');
  f.select.getClientRects = () => [];
  const req = input('preview', { fields: [{ name: 'route', value: 'South' }] });
  const preview = await run(req, f);
  assert.equal(preview.status, 'ok');
  assert.equal(preview.changes[0].to, 'South');
  assert.doesNotMatch(JSON.stringify(preview), /HIDDEN-LABEL|BACKING-ID/);
  assert.doesNotMatch(JSON.stringify(await run(input('inspect'), f)), /HIDDEN-LABEL|BACKING-ID/);
  assert.equal((await run({ ...req, fields: [{ name: 'route', value: 'BACKING-ID' }] }, f)).status, 'field');
});

test('a field that does not round-trip cannot dispatch events or authorize submission', async () => {
  const f = fixture();
  Object.defineProperty(f.name, 'value', { get: () => 'Old name', set() {} });
  const preview = await run(input('preview'), f);
  const result = await run(input('commit', { expectedFingerprint: preview.fingerprint }), f);
  assert.equal(result.status, 'changed');
  assert.equal(f.save.getAttribute('data-ibos-confirmed-submit'), null);
  assert.deepEqual(f.name.events, []);
});
