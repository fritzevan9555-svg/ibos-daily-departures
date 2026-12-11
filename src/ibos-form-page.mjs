// Ego evaluates this function's source in the page. Keep all helpers inside it.
export async function ibosFormPage(input, doc = globalThis.document, pageLocation = globalThis.location) {
  const { phase, section, operation, recordId, fields = [] } = input;
  const origin = 'https://ibos.id';
  const marker = 'data-ibos-confirmed-submit';
  const marked = () => all(doc, '[data-ibos-confirmed-submit="yes"]');
  const all = (root, selector) => Array.from(root.querySelectorAll(selector));
  const attr = (node, name) => node.getAttribute(name);
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const secret = /password|passwd|passphrase|passcode|secret|token|csrf|cookie|session|credential|api[ _-]?key|private[ _-]?key|authorization|one.time.code/i;
  const safeId = (id) => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id);
  const fail = (status) => { throw status; };
  const only = (items) => items.length === 1 ? items[0] : null;
  const disabled = (node) => !!node.disabled || !!node.matches?.(':disabled');
  function visible(node) {
    return !!node && node.isConnected !== false && !node.hidden &&
      !node.closest?.('[hidden], [inert], [aria-hidden="true"]') &&
      node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false &&
      (!node.getClientRects || node.getClientRects().length > 0);
  }

  // Avoid reading the text of controls (including textarea and select descendants).
  function display(node) {
    if (!visible(node) || /^(FORM|INPUT|SELECT|TEXTAREA|SCRIPT|STYLE|TEMPLATE)$/.test(node.tagName) ||
        (node.tagName === 'BUTTON' && !node.classList.contains('dropdown-toggle')) ||
        node.matches?.('.select2-container, .select2-dropdown, .close')) return '';
    if (!node.children?.length) return clean(node.innerText ?? node.textContent);
    return clean(Array.from(node.childNodes || node.children, (child) =>
      child.nodeType === 3 ? child.textContent : child.tagName ? display(child) : '').join(' '));
  }

  function parse(raw, base) {
    if (!raw || raw.length > 4096 || /[\\#\u0000-\u0020\u007f]/.test(raw) ||
        /(?:^|\/)\.{1,2}(?:\/|$)|%/.test(raw.split('?')[0])) return null;
    try {
      const url = new URL(raw, base);
      return url.origin === origin && !url.username && !url.password ? url : null;
    } catch { return null; }
  }
  function allowedKeys(url, keys) {
    return [...url.searchParams.keys()].every((key) => keys.includes(key) && url.searchParams.getAll(key).length === 1);
  }
  function listUrl(url) {
    if (url?.pathname !== section || !allowedKeys(url, ['page'])) return false;
    const page = url.searchParams.get('page');
    return page === null || (/^(0|[1-9]\d*)$/.test(page) && Number.isSafeInteger(Number(page)));
  }
  function returnUrl(raw, base) {
    return /^(?:\/(?!\/)|https:\/\/)/.test(raw) && listUrl(parse(raw, base));
  }
  function formUrl(url, op, id) {
    if (url?.pathname !== section + (op === 'create' ? 'new' : op) + '/') return false;
    if (op === 'delete') return !url.search;
    if (!allowedKeys(url, op === 'edit' ? ['id', 'url'] : ['url'])) return false;
    const params = url.searchParams;
    return (op !== 'edit' || (safeId(id) && params.get('id') === id)) &&
      (!params.has('url') || returnUrl(params.get('url'), url));
  }
  function context() {
    const loc = pageLocation;
    const current = parse(loc.href || (loc.origin + loc.pathname + (loc.search || '') + (loc.hash || '')));
    if (loc.origin !== origin || !current || current.pathname !== loc.pathname ||
        !/^\/admin\/(?:[a-z0-9_-]+\/)+$/i.test(section) ||
        /[\/_-](?:new|edit|delete|remove|action|create|add|logout|login|signin|signout|account|profile|users?|password|auth|settings)(?:view|s|[\/_-]|$)/i.test(section)) fail('access');
    const onList = listUrl(current);
    if (phase === 'list' || phase === 'target' || operation === 'delete') {
      if (!onList) fail('access');
    } else if (!(phase === 'result' && onList) && !formUrl(current, operation, recordId)) fail('access');
    const logout = only(all(doc, 'a[href="/admin/logout/"]'));
    const toggle = logout?.closest('.btn-group')?.querySelector('.dropdown-toggle');
    const account = display(toggle);
    if (!account || account.length > 200) fail('access');
    return { current, account, title: clean(doc.title).slice(0, 160) };
  }

  function receipt() {
    if (all(doc, '.alert-danger, .alert-error, .has-error, .is-invalid, .invalid-feedback, .field-error')
      .some((node) => visible(node) && (display(node) || node.matches('.has-error, .is-invalid')))) {
      return { status: 'invalid', message: 'iBOS reported an error. Check the form before retrying.' };
    }
    const text = only(all(doc, '.alert-success').map(display).filter(Boolean));
    const patterns = {
      create: /^(?:record (?:was )?successfully created|(?:data|rekaman) berhasil (?:dibuat|ditambahkan))[.!]?$/i,
      edit: /^(?:record (?:was )?successfully (?:saved|updated)|(?:data|rekaman) berhasil (?:disimpan|diubah|diperbarui))[.!]?$/i,
      delete: /^(?:record (?:was )?successfully deleted|(?:data|rekaman) berhasil dihapus)[.!]?$/i,
    };
    if (!text || !patterns[operation].test(text.replace(/^×\s*/, ''))) return { status: 'unknown' };
    const verb = { create: 'created', edit: 'saved', delete: 'deleted' }[operation];
    return { status: 'ok', message: `Record was successfully ${verb}.` };
  }

  function post(form, current, op, id) {
    if (!visible(form) || form.method.toLowerCase() !== 'post' || !/^(?:_self)?$/i.test(form.target) ||
        form.noValidate || doc.querySelector('base[target]') ||
        !/^(?:application\/x-www-form-urlencoded|multipart\/form-data)$/i.test(form.enctype || attr(form, 'enctype') || 'application/x-www-form-urlencoded') ||
        ['onsubmit', 'novalidate', 'data-remote', 'hx-post', 'hx-get', 'data-ajax'].some((key) => form.hasAttribute(key))) return null;
    const action = attr(form, 'action') ? parse(attr(form, 'action'), current) : current;
    if (!formUrl(action, op, id) || (attr(form, 'action') && form.action !== action.href)) return null;
    const controls = Array.from(form.elements);
    if (controls.some((el) => el.form !== form || el.isConnected === false || el.type === 'file' ||
        el.type === 'image' || el.name === '_method' || el.hasAttribute('dirname'))) return null;
    const deleting = op === 'delete';
    const fallbacks = controls.filter((el) => el.name === 'url' && el.type === 'hidden');
    if (deleting || fallbacks.length) {
      const fallback = only(fallbacks);
      if (!fallback || disabled(fallback) || !returnUrl(fallback.value, current)) return null;
    }
    const submit = only(controls.filter((el) => el.type === 'submit' && !el.name && (deleting
      ? el.tagName === 'BUTTON' && attr(el, 'title') === 'Delete record'
      : el.tagName === 'INPUT' && el.value === 'Save' && el.classList.contains('btn') && el.classList.contains('btn-primary'))));
    if (!visible(submit) || disabled(submit) || !/^(?:_self)?$/i.test(attr(submit, 'formtarget') || '') ||
        ['formaction', 'formmethod', 'formnovalidate', 'formenctype', 'data-remote', 'hx-post', 'hx-get'].some((key) => submit.hasAttribute(key))) return null;
    if (deleting) {
      if (!/^return\s+faHelpers\.safeConfirm\(\s*(['"])Are you sure you want to delete this record\?\1\s*\)\s*;?$/.test((attr(submit, 'onclick') || '').trim())) return null;
      if (controls.some((el) => el !== submit && (el.tagName !== 'INPUT' || el.type !== 'hidden'))) return null;
    } else if (submit.hasAttribute('onclick')) return null;
    const ids = controls.filter((el) => el.name === 'id' && !disabled(el));
    if ((deleting || (op === 'edit' && ids.length)) && (only(ids)?.value !== id || ids[0].type !== 'hidden')) return null;
    return { form, controls, submit, action: action.href };
  }

  function listing(current) {
    const table = only(all(doc, '.model-list').filter(visible));
    if (!table) fail('layout');
    const create = only(all(doc, '.nav-tabs a[href]').filter((a) =>
      display(a) === 'Create' && attr(a, 'title') === 'Create New Record'));
    const newUrl = create && parse(attr(create, 'href'), current);
    const createUrl = formUrl(newUrl, 'create') ? newUrl.href : null;
    const headers = all(table, 'thead th');
    const rows = [];
    const seen = new Set();
    for (const row of all(table, 'tbody tr').filter(visible)) {
      const edits = all(row, 'a.icon').filter((a) => visible(a) && attr(a, 'title') === 'Edit Record');
      const forms = all(row, 'form.icon').filter(visible);
      const edit = only(edits);
      const link = edit && parse(attr(edit, 'href'), current);
      const editId = link?.searchParams.get('id');
      const editUrl = formUrl(link, 'edit', editId) ? link.href : null;
      const form = only(forms);
      const id = form && only(Array.from(form.elements).filter((el) => el.type === 'hidden' && el.name === 'id'))?.value;
      const deletion = safeId(id) && post(form, current, 'delete', id);
      if (edits.length > 1 || forms.length > 1 || (editUrl && id && editId !== id)) fail('layout');
      const key = editUrl ? editId : deletion ? id : null;
      if (key) {
        if (seen.has(key)) fail('layout');
        seen.add(key);
      }
      const columns = all(row, 'td');
      if (!key && columns.length === 1 && columns[0].hasAttribute('colspan')) continue;
      const cells = columns.map((cell, i) => {
        if (secret.test([attr(cell, 'class'), attr(cell, 'data-label'), display(headers[i])].join(' '))) return '';
        return display(cell);
      }).filter(Boolean);
      if (!key && !cells.length) continue;
      rows.push({ recordId: key, summary: cells.join(' · ').slice(0, 300), editUrl, deletion, cells });
    }
    return { rows, createUrl };
  }

  function discover({ current, account, title }) {
    const { rows, createUrl } = listing(current);
    if (phase === 'list') {
      const output = { status: 'ok', account, title, canCreate: !!createUrl,
        rows: rows.slice(0, 100).map(({ recordId, summary, editUrl, deletion }) =>
          ({ recordId, summary, canEdit: !!editUrl, canDelete: !!deletion })) };
      const next = Number(current.searchParams.get('page')) + 1;
      if (all(doc, '.pagination a[href]').some((a) => {
        const url = parse(attr(a, 'href'), current);
        return visible(a) && listUrl(url) && url.searchParams.get('page') === String(next);
      })) output.nextPage = next;
      return output;
    }
    const row = rows.find((entry) => entry.recordId === recordId);
    if (phase === 'target') {
      const url = operation === 'create' ? createUrl : operation === 'edit' ? row?.editUrl : row?.deletion && current.href;
      return url ? { status: 'ok', url } : { status: 'not_found' };
    }
    if (!row?.deletion) fail('not_found');
    return { ...row.deletion, summary: row.summary, cells: row.cells };
  }

  // Keep backing data separate from the small, public inspection/confirmation objects.
  function describe(el) {
    const { tagName, name } = el;
    const select = tagName === 'SELECT';
    const type = select ? (el.multiple ? 'select-multiple' : 'select-one') : tagName === 'TEXTAREA' ? 'textarea' : el.type;
    const generated = tagName === 'INPUT' && (el.closest('.select2-container, .select2-drop, .select2-dropdown') ||
      el.matches('.select2-input, .select2-search__field, .select2-focusser') || /^s2id_|^select2-/.test(el.id));
    const nativeSelect2 = select && (el.matches('.select2-hidden-accessible, .select2-offscreen') ||
      /^select2/.test(attr(el, 'data-role') || ''));
    const label = clean(Array.from(el.labels || [], display).join(' ')).replace(/\s*\*$/, '') || name;
    const sensitive = type === 'password' || secret.test([name, el.id, label, attr(el, 'autocomplete')].join(' '));
    const supported = select || tagName === 'TEXTAREA' || (tagName === 'INPUT' &&
      /^(?:text|date|time|datetime-local|month|week|number|email|tel|url|search|checkbox)$/.test(type));
    const editable = !!(supported && name && !generated && !sensitive && !disabled(el) && !el.readOnly &&
      (visible(el) || nativeSelect2) && !el.hidden);
    if (!generated && type !== 'hidden' && !disabled(el) && phase !== 'inspect' &&
        (sensitive || (!supported && !['submit', 'button', 'reset', 'fieldset'].includes(type)))) fail('layout');
    const options = select ? Array.from(el.options, (option) => ({
      label: clean(option.label || option.textContent), value: option.value,
      blocked: !!(option.disabled || option.hidden || option.parentElement?.disabled || option.parentElement?.hidden ||
        attr(option, 'aria-hidden') === 'true' || option.closest('optgroup[aria-hidden="true"]')),
    })) : undefined;
    const value = select ? Array.from(el.options, (option, index) => option.selected ? index : -1).filter((index) => index >= 0)
      : type === 'checkbox' ? !!el.checked : sensitive && type !== 'hidden' ? null : el.value;
    const meta = {
      tagName, name, type, label, editable, options, disabled: disabled(el), required: !!el.required,
      readOnly: !!el.readOnly, backing: type === 'checkbox' ? el.value : undefined,
      constraints: ['min', 'max', 'minlength', 'maxlength', 'step', 'pattern'].map((key) => attr(el, key)),
    };
    return { meta, value };
  }

  function snapshot() {
    const page = context();
    let info;
    if (operation === 'delete') info = discover(page);
    else {
      const form = only(all(doc, 'form.admin-form'));
      if (!form?.classList.contains('form-horizontal')) fail('layout');
      info = post(form, page.current, operation, recordId);
      if (!info) fail('layout');
    }
    const { form, controls, submit, action, summary, cells } = info;
    const target = operation === 'create' ? 'Create' : operation === 'edit' ? `Edit #${recordId}` : `Delete #${recordId} — ${summary}`;
    const publicInfo = { status: 'ok', account: page.account, title: page.title, target };
    const state = {
      ...publicInfo, url: page.current.href, section, operation, recordId, action, cells,
      form: [attr(form, 'id'), form.method, form.target, form.enctype, attr(form, 'action')],
      submit: [controls.indexOf(submit), attr(submit, 'formtarget'), attr(submit, 'onclick')],
      entries: controls.map(describe),
    };
    return { publicInfo, state, controls, form, submit };
  }

  function inspect({ publicInfo, state }) {
    const exposed = state.entries.filter(({ meta }) => meta.editable);
    if (exposed.length > 100) fail('layout');
    return { ...publicInfo, fields: exposed.map(({ meta: { name, label, type, required, options } }) => {
      const field = { name, label, type, required };
      if (name.length > 200 || label.length > 512) fail('layout');
      if (options) field.options = options.filter((o) => !o.blocked && o.label && o.label.length <= 2000 &&
        o.value.trim()).slice(0, 100).map((o) => o.label);
      return field;
    }) };
  }

  function plan({ state, controls }) {
    if (!Array.isArray(fields) || (operation === 'delete' ? fields.length : !fields.length)) fail('field');
    const used = new Set();
    return fields.map(({ name, value }) => {
      const index = only(controls.map((el, i) => el.name === name ? i : -1).filter((i) => i >= 0));
      if (index === null || used.has(name)) fail('field');
      used.add(name);
      const { meta, value: before } = state.entries[index];
      if (!meta.editable) fail('field');
      const { label, type, options } = meta;
      let after = value;
      let from = before;
      let to = value;
      if (options) {
        const multiple = type === 'select-multiple';
        if (Array.isArray(value) !== multiple) fail('field');
        const labels = multiple ? value : [value];
        after = labels.map((text) => {
          if (typeof text !== 'string' || !clean(text)) fail('field');
          const option = only(options.filter((o) => o.label === clean(text) && !o.blocked));
          if (!option?.value.trim() || !only(options.filter((o) => o.value === option.value))) fail('field');
          return options.indexOf(option);
        }).sort((a, b) => a - b);
        if (new Set(after).size !== after.length) fail('field');
        const shown = (indices) => multiple ? indices.map((i) => options[i].label) : options[indices[0]]?.label || '';
        from = before.some((i) => options[i].blocked) ? undefined : shown(before);
        to = shown(after);
      } else if (typeof value !== (type === 'checkbox' ? 'boolean' : 'string')) fail('field');
      if (label.length > 512 || [from, to].some((v) => Array.isArray(v)
        ? v.length > 100 || v.some((s) => s.length > 2000) : v?.length > 2000)) fail('field');
      const change = from === undefined ? { label, to } : { label, from, to };
      return { index, name, value, after, change };
    });
  }

  function apply(el, { meta, value }) {
    if (meta.type === 'checkbox') el.checked = value;
    else if (meta.type === 'select-multiple') {
      Array.from(el.options).forEach((option, i) => { option.selected = value.includes(i); });
    } else if (meta.type === 'select-one') el.value = meta.options[value[0]].value;
    else el.value = value;
  }

  // Re-read after the digest yields and again after synchronous DOM handlers run.
  function verify(original) {
    const actual = snapshot();
    if (original.form !== actual.form || original.submit !== actual.submit ||
        original.controls.some((el, i) => actual.controls[i] !== el) ||
        JSON.stringify(original.state) !== JSON.stringify(actual.state)) fail('changed');
  }
  function revoke() {
    for (const node of marked()) node.removeAttribute(marker);
  }

  try {
    if (phase === 'commit') revoke();
    if (phase !== 'list' && (!['create', 'edit', 'delete'].includes(operation) ||
        (operation === 'create' ? recordId != null : !safeId(recordId)))) fail('invalid');
    if (phase === 'list' || phase === 'target') return discover(context());
    if (phase === 'result') {
      context();
      return receipt();
    }
    if (!['inspect', 'preview', 'commit'].includes(phase)) fail('invalid');
    const original = snapshot();
    if (phase === 'inspect') return inspect(original);
    const requests = plan(original);
    const bytes = new TextEncoder().encode(JSON.stringify([original.state, requests]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const fingerprint = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    if (phase === 'preview') {
      return { ...original.publicInfo, changes: requests.map((request) => request.change), fingerprint };
    }
    if (fingerprint !== input.expectedFingerprint) fail('changed');
    verify(original);
    const { state, controls, form, submit } = original;
    for (const { index, after } of requests) {
      state.entries[index].value = after;
      apply(controls[index], state.entries[index]);
    }
    verify(original);
    if (!form.checkValidity()) fail('invalid');
    for (const { index } of requests) {
      for (const event of ['input', 'change']) controls[index].dispatchEvent(new Event(event, { bubbles: true }));
    }
    if (!form.checkValidity()) fail('invalid');
    verify(original);
    submit.setAttribute(marker, 'yes');
    if (only(marked()) !== submit) fail('changed');
    return { status: 'ok' };
  } catch (error) {
    if (phase === 'commit') {
      try { revoke(); } catch { /* Incomplete DOM. No submit is authorized. */ }
    }
    return { status: ['access', 'changed', 'field', 'invalid', 'not_found'].includes(error) ? error : 'layout' };
  }
}
