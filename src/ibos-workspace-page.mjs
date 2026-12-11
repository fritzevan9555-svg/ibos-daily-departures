// This function is serialized into the browser, so all helpers live inside it.
export async function ibosWorkspacePage(input, doc = document, loc = location) {
  const attr = (node, name) => node?.getAttribute?.(name);
  const all = (node, selector) => Array.from(node.querySelectorAll(selector));
  const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const secret = /password|passwd|passphrase|passcode|credential|secret|token|csrf|cookie|session|(?:^|[^a-z])(?:api[ _-]?)?key(?:$|[^a-z])|private[ _-]?key|authorization|(?:^|[^a-z])pin(?:$|[^a-z])|(?:^|[^a-z])otp(?:$|[^a-z])|one[ _-]?time[ _-]?(?:code|password)/i;
  const authPath = /(?:^|[^a-z0-9])(?:o?auth(?:entication|2)?|(?:log|sign)[ _-]?(?:in|out)|credentials?|password|otp|mfa|2fa)(?:$|[^a-z0-9])/i;
  const roles = ['button', 'link', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'slider', 'spinbutton'];
  const fail = (status) => { throw status; };
  const markerName = 'data-ibos-workspace-control';
  const editable = (node) => node.isContentEditable || ['', 'true', 'plaintext-only'].includes(attr(node, 'contenteditable'));
  const disabled = (node) => !!node.disabled || node.matches?.(':disabled') || node.closest?.('[aria-disabled="true"]');
  function visible(node) {
    if (!node || node.isConnected === false || node.hidden || node.closest?.('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return false;
    if (node.getClientRects && !node.getClientRects().length) return false;
    const style = doc.defaultView?.getComputedStyle?.(node);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.opacity !== '0');
  }
  function sensitive(node, label = '') {
    const keys = ['name', 'id', 'aria-label', 'autocomplete', 'placeholder', 'type', 'data-label', 'class', 'title'];
    return secret.test([label, ...keys.map((key) => attr(node, key))].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2'));
  }
  // The same table classification protects rendered text and action candidates.
  let tableCache = new WeakMap();
  function tableCells(table) {
    if (tableCache.has(table)) return tableCache.get(table);
    const blocked = new Set();
    tableCache.set(table, blocked);
    const rows = all(table, 'tr').filter((row) => row.closest?.('table') === table && visible(row));
    const columns = new Set();
    const cellsOf = (row) => Array.from(row.children || []).filter((cell) =>
      cell.tagName === 'TH' || cell.tagName === 'TD');
    const isSensitive = (cell) => !visible(cell) || sensitive(cell) || secret.test(textOf(cell, 512, true, true));
    const width = (cell) => {
      const span = Number(attr(cell, 'colspan') || 1);
      return Number.isInteger(span) && span > 0 && span <= 100 ? span : 1;
    };
    for (const row of rows) {
      const cells = cellsOf(row);
      const headers = cells.filter((cell) => cell.tagName === 'TH');
      // A row containing data cells uses its headers as row labels.
      if (cells.some((cell) => cell.tagName === 'TD')) {
        if (headers.some(isSensitive)) cells.forEach((cell) => blocked.add(cell));
        continue;
      }
      let index = 0;
      for (const cell of cells) {
        const span = width(cell);
        if (cell.tagName === 'TH' && isSensitive(cell)) {
          blocked.add(cell);
          for (let offset = 0; offset < span; offset++) columns.add(index + offset);
        }
        index += span;
      }
    }
    for (const row of rows) {
      let index = 0;
      for (const cell of cellsOf(row)) {
        const span = width(cell);
        if (sensitive(cell) || Array.from({ length: span }, (_, offset) => index + offset)
          .some((column) => columns.has(column))) blocked.add(cell);
        index += span;
      }
    }
    return blocked;
  }
  function sensitiveColumn(node) {
    for (let current = node; current; current = current.parentElement) {
      if (current.tagName !== 'TD' && current.tagName !== 'TH') continue;
      const table = current.closest?.('table');
      if (table && tableCells(table).has(current)) return true;
    }
    return false;
  }
  function optionVisible(option) {
    const style = doc.defaultView?.getComputedStyle?.(option);
    return !option.hidden && !option.disabled && attr(option, 'aria-hidden') !== 'true' &&
      !option.closest?.('[hidden], [inert], [aria-hidden="true"], optgroup[disabled]') &&
      (!style || (style.display !== 'none' && style.visibility !== 'hidden'));
  }
  // Walk rendered nodes without reading control values or concealed subtrees.
  function textOf(node, limit = 8000, allowControl = false, keepSensitiveText = false) {
    let count = 0;
    let visits = 0;
    const parts = [];
    function walk(current) {
      if (count >= limit || ++visits > 12000 || !visible(current)) return;
      const tag = current.tagName || '';
      if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|INPUT|TEXTAREA|SELECT|OPTION)$/.test(tag) ||
          sensitive(current) || (!keepSensitiveText && sensitiveColumn(current)) ||
          (!allowControl && /^(BUTTON|A)$/.test(tag)) ||
          (!allowControl && (roles.includes(attr(current, 'role')) || editable(current)))) return;
      const children = Array.from(current.childNodes || []);
      // A short inline group often consists of a label and its value.
      if (!keepSensitiveText && /^(P|LI|SPAN|LABEL|DT|DD)$/.test(tag) && children.length <= 16 &&
          children.some((child) => child.nodeType === 3
            ? secret.test(child.textContent || '')
            : child.tagName && visible(child) && secret.test(textOf(child, 512, true, true)))) return;
      for (const child of children) {
        if (count >= limit || visits > 12000) break;
        if (child.nodeType === 3) {
          const value = clean(child.textContent).slice(0, limit - count);
          if (value && (keepSensitiveText || !secret.test(value))) {
            parts.push(value);
            count += value.length + 1;
          }
        } else if (child.tagName) walk(child);
      }
    }
    walk(node);
    return clean(parts.join(' ')).slice(0, limit);
  }
  function account() {
    const pairs = [];
    for (const [selector, container] of [['a[href="/admin/logout/"]', '.btn-group'], ['a[href="/logout"]', '.dropdown']]) {
      if (input.phase === 'identity' && (loc.pathname === '/') !== (container === '.dropdown')) continue;
      for (const logout of all(doc, selector)) {
        const group = logout.closest(container);
        const toggles = group ? all(group, '.dropdown-toggle').filter(visible) : [];
        if (toggles.length > 1) fail('access');
        if (toggles.length) pairs.push(toggles[0]);
      }
    }
    const unique = [...new Set(pairs)];
    if (unique.length > 1) fail('access');
    if (!unique.length) return undefined;
    const value = textOf(unique[0], 257, true, true);
    if (!value || value.length > 256 || secret.test(value)) fail('access');
    return value;
  }
  function destination(raw, base, allowBlob = false) {
    if (!raw || raw.length > 4096 || /[\\\u0000-\u001f\u007f]/.test(raw)) return null;
    try {
      const url = new URL(raw, base);
      if (allowBlob && url.protocol === 'blob:' && url.origin === 'https://ibos.id' &&
          /^blob:https:\/\/ibos\.id\//.test(url.href)) return url.href;
      const path = decodeURIComponent(url.pathname);
      if (url.origin !== 'https://ibos.id' || url.protocol !== 'https:' || url.username || url.password ||
          !/^\/(?!\/)/.test(path) || /[%\\\u0000-\u001f\u007f]/.test(path) || authPath.test(path)) return null;
      return url.href;
    } catch { return null; }
  }
  function safeNavigation(node, base) {
    const anchor = node.closest?.('a[href]');
    const form = node.form || node.closest?.('form');
    const defaultTarget = attr(doc.querySelector('base[target]'), 'target');
    const sameTab = (target) => /^(?:_self)?$/i.test(target ?? defaultTarget ?? '');
    const navigation = {};
    if (anchor) {
      const raw = attr(anchor, 'href');
      // iBOS uses this literal no-op for its Bootstrap dropdown toggles.
      const dropdown = raw === 'javascript:void(0)' && attr(anchor, 'data-toggle') === 'dropdown';
      const href = dropdown ? raw : destination(raw, base, true);
      if (!href || !sameTab(attr(anchor, 'target')) || (anchor.href && anchor.href !== href)) return null;
      navigation.href = href;
    }
    if (form) {
      const action = attr(node, 'formaction') ?? attr(form, 'action');
      navigation.action = destination(action || loc.href || loc.pathname, action ? base : loc.origin);
      if (!navigation.action || !sameTab(attr(node, 'formtarget') ?? attr(form, 'target'))) return null;
      navigation.method = (attr(node, 'formmethod') || attr(form, 'method') || 'get').toLowerCase();
      navigation.form = attr(form, 'id');
    }
    return navigation;
  }
  function labelOf(node) {
    function readLabels(nodes) {
      const rendered = nodes.filter(visible);
      if (rendered.some((el) => sensitive(el) || sensitiveColumn(el))) return null;
      return rendered.map((el) => textOf(el, 512, true, true)).join(' ');
    }
    const labels = readLabels(Array.from(node.labels || []));
    const references = readLabels((attr(node, 'aria-labelledby') || '').split(/\s+/)
      .filter(Boolean).map((id) => doc.getElementById?.(id)));
    if (labels === null || references === null || secret.test(labels) || secret.test(references)) return null;
    const buttonValue = node.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(node.type || '') ? node.value : '';
    return clean(attr(node, 'aria-label') || references || labels || textOf(node, 512, true, true) ||
      buttonValue || attr(node, 'alt') || attr(node, 'title') || attr(node, 'placeholder') ||
      attr(node, 'name') || attr(node, 'role') || node.tagName.toLowerCase()).slice(0, 512);
  }
  function kindOf(node) {
    const tag = node.tagName;
    const type = (node.type || attr(node, 'type') || '').toLowerCase();
    const role = (attr(node, 'role') || '').toLowerCase();
    if (tag === 'A' || role === 'link') return 'link';
    if (tag === 'SELECT') return 'select';
    if (tag === 'INPUT' && type === 'file') return 'file';
    if (type === 'checkbox' || role === 'checkbox' || role === 'switch') return 'checkbox';
    if (type === 'radio' || role === 'radio') return 'radio';
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && !/^(submit|button|reset|image)$/.test(type)) ||
        editable(node) || role === 'textbox' || role === 'searchbox') return 'field';
    if (tag === 'BUTTON' || tag === 'INPUT' || role === 'button') return 'button';
    return role || 'control';
  }
  function describe(node, base) {
    if (!visible(node) || disabled(node) || sensitiveColumn(node) || node.type === 'hidden' ||
        node.matches?.('.select2-offscreen, .select2-hidden-accessible, .select2-focusser')) return null;
    const label = labelOf(node);
    if (!label || sensitive(node, label) || authPath.test(label)) return null;
    const navigation = safeNavigation(node, base);
    if (navigation === null) return null;
    const kind = kindOf(node);
    const type = (node.type || attr(node, 'type') || '').toLowerCase();
    const publicInfo = { label, kind };
    // Private state binds the action to backing values without returning them to the host.
    const state = {
      label, kind, type, navigation, tag: node.tagName, id: attr(node, 'id'), name: attr(node, 'name'),
      role: attr(node, 'role'), expanded: attr(node, 'aria-expanded'), selected: attr(node, 'aria-selected'),
      readOnly: !!node.readOnly || attr(node, 'aria-readonly') === 'true',
    };
    let options;
    if (kind === 'select') {
      options = [];
      for (const option of Array.from(node.options || []).filter(optionVisible)) {
        const label = option.label ?? option.textContent;
        if (label?.trim() && label.length <= 2000 && !secret.test(label)) {
          options.push({ label, value: option.value, selected: !!option.selected });
        }
      }
      publicInfo.options = options.map((option) => option.label).slice(0, 120);
      const current = options.filter((option) => option.selected).map((option) => option.label).join(', ');
      publicInfo.current = current.slice(0, 2000);
      state.options = options;
      state.multiple = !!node.multiple;
    } else if (kind === 'checkbox' || kind === 'radio') {
      publicInfo.current = node.checked !== undefined ? !!node.checked : attr(node, 'aria-checked') === 'true';
      state.current = publicInfo.current;
      state.value = node.value;
    } else if (kind === 'file') {
      if (node.webkitdirectory || attr(node, 'webkitdirectory') != null) return null;
      const accept = attr(node, 'accept') || '';
      if (accept.length > 2000 || /[\u0000-\u001f\u007f-\u009f]/.test(accept)) return null;
      publicInfo.accept = accept;
      state.accept = accept;
      state.multiple = !!node.multiple;
    } else if (kind === 'field') {
      const current = editable(node) ? textOf(node, 8000, true) : node.value ?? attr(node, 'aria-valuetext') ?? '';
      publicInfo.current = String(current).slice(0, 2000);
      state.current = String(current);
    } else if (kind === 'button') state.value = node.value;
    return { node, publicInfo, state, options };
  }
  function snapshot() {
    if (!doc?.querySelectorAll || !loc || loc.origin !== 'https://ibos.id') fail('access');
    const view = doc.defaultView;
    if (view && 'top' in view && view.top !== view) fail('access');
    let url;
    try { url = new URL(loc.href || loc.origin + loc.pathname + (loc.search || '') + (loc.hash || '')); } catch { fail('access'); }
    if (url.pathname !== loc.pathname || !destination(url.href, loc.origin)) fail('access');
    const paths = ['/admin', '/admin/', '/'];
    if (input.phase === 'identity' && !paths.includes(loc.pathname)) fail('access');
    tableCache = new WeakMap();
    const otp = /one[ _-]?time[ _-]?(?:code|password)|(?:^|[^a-z])otp(?:$|[^a-z])/i;
    for (const node of all(doc, 'input')) {
      if (node.type === 'hidden' || !visible(node)) continue;
      if (node.type === 'password') fail('handoff');
      const hints = ['autocomplete', 'name', 'id', 'aria-label', 'placeholder'].map((key) => attr(node, key));
      const labels = Array.from(node.labels || [], (label) => textOf(label, 512, true, true));
      if (otp.test([...hints, ...labels].join(' '))) fail('handoff');
    }
    if (all(doc, 'form').some((form) => {
      if (!visible(form)) return false;
      const controls = all(form, 'input, button').filter((node) => node.type !== 'hidden' && visible(node));
      const loginAction = authPath.test(attr(form, 'action') || '');
      const username = controls.some((node) => /user[ _-]?name|email/i.test([attr(node, 'name'), attr(node, 'autocomplete'), attr(node, 'aria-label')].join(' ')));
      const loginButton = controls.some((node) => /^(?:log[ -]?in|sign[ -]?in)$/i.test(labelOf(node)));
      return controls.length && (loginAction || (username && loginButton));
    })) fail('handoff');
    const user = account();
    if (input.phase === 'identity') {
      if (!user) fail('access');
      return { identity: user };
    }
    const rawTitle = clean(doc.title).slice(0, 256);
    const title = secret.test(rawTitle) ? '[redacted]' : rawTitle || 'iBOS';
    const regions = 'main, [role="main"], nav, header';
    const roots = all(doc, regions).filter((node) => visible(node) && !node.parentElement?.closest?.(regions));
    const primary = (node) => node.tagName === 'MAIN' || attr(node, 'role') === 'main';
    const uniqueRoots = roots.some(primary) ? [...roots.filter(primary), ...roots.filter((node) => !primary(node))]
      : [doc.body || doc.documentElement];
    let remaining = 8000;
    const segments = [];
    for (const root of uniqueRoots) {
      if (remaining <= 0) break;
      const segment = textOf(root, remaining);
      if (segment) { segments.push(segment); remaining -= segment.length + 1; }
    }
    const text = segments.join(' ').slice(0, 8000);
    const controls = [];
    for (const node of all(doc, 'a[href], a[data-toggle], a.select2-choice, input, textarea, select, button, [role], [contenteditable]')) {
      if (!/^(A|INPUT|TEXTAREA|SELECT|BUTTON)$/.test(node.tagName) &&
          !roles.includes(attr(node, 'role')) && !editable(node)) continue;
      const entry = describe(node, doc.baseURI || url.href);
      if (entry) controls.push(entry);
      if (controls.length === 120) break;
    }
    const state = { url: url.href, account: user || null, title, text, controls: controls.map((entry) => entry.state) };
    return { state, controls, user, title, text };
  }
  async function hash(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  // Each digest yields to the page. Also reject a replacement with identical visible state.
  function verify(first) {
    const next = snapshot();
    if (JSON.stringify(first.state) !== JSON.stringify(next.state) ||
        first.controls.some((entry, i) => entry.node !== next.controls[i].node)) fail('changed');
  }
  function action(entry) {
    const { kind, label } = entry.publicInfo;
    const { operation, value } = input;
    let change = { label, to: operation };
    if (operation === 'upload') {
      if (kind !== 'file' || entry.node.tagName !== 'INPUT' || entry.state.type !== 'file' || value !== undefined) fail('field');
    } else if (operation === 'export') {
      if (!['button', 'link'].includes(kind) || value !== undefined) fail('field');
    } else if (kind === 'file' || entry.state.navigation?.href?.startsWith('blob:')) {
      fail('field');
    } else if (operation === 'click') {
      if (value !== undefined) fail('field');
    } else if (operation === 'fill') {
      const fillable = entry.node.tagName !== 'INPUT' || /^(?:text|search|email|tel|url|number|date|time|datetime-local|month|week)$/.test(entry.state.type || 'text');
      if (kind !== 'field' || !fillable || entry.state.readOnly || typeof value !== 'string' ||
          value.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) fail('field');
      change = { label, from: entry.publicInfo.current, to: value };
    } else if (operation === 'select') {
      if (kind !== 'select' || entry.state.readOnly || !entry.publicInfo.options.includes(value) ||
          entry.options.filter((option) => option.label === value).length !== 1) fail('field');
      change = { label, from: entry.publicInfo.current, to: value };
    } else if (operation === 'check') {
      if (entry.node.tagName !== 'INPUT' || !['checkbox', 'radio'].includes(entry.state.type) ||
          entry.state.readOnly || typeof value !== 'boolean' || (kind === 'radio' && !value)) fail('field');
      change = { label, from: entry.publicInfo.current, to: value };
    } else if (operation === 'press') {
      if (!['Enter', 'Space', 'ArrowUp', 'ArrowDown', 'Escape', 'Tab'].includes(value)) fail('field');
      const form = entry.node.form;
      if (value === 'Enter' && kind === 'field' && entry.node.tagName === 'INPUT' && form) {
        const submitters = Array.from(form.elements || all(form, 'button, input'));
        if (submitters.some((node) => /^(submit|image)$/.test(node.type) && !disabled(node) &&
            !safeNavigation(node, doc.baseURI || loc.href))) fail('field');
      }
      change = { label, to: value };
    } else fail('field');
    return change;
  }
  try {
    if (!input || !['identity', 'inspect', 'preview', 'mark'].includes(input.phase)) fail('field');
    input = { ...input };
    const first = snapshot();
    if (input.phase === 'identity') return { status: 'ok', account: first.identity };
    const revision = await hash(first.state);
    verify(first);
    const extra = first.user ? { account: first.user } : {};
    if (input.phase === 'inspect') return { status: 'ok', ...extra, title: first.title, path: loc.pathname, revision, text: first.text, controls: first.controls.map((entry, i) => ({ id: `c${i + 1}`, ...entry.publicInfo })) };
    if (input.revision !== revision) fail('changed');
    if (typeof input.controlId !== 'string' || !/^c[1-9]\d*$/.test(input.controlId)) fail('not_found');
    const entry = first.controls[Number(input.controlId.slice(1)) - 1];
    if (!entry) fail('not_found');
    const change = action(entry);
    const fingerprint = await hash([revision, input.controlId, input.operation, input.value ?? null, entry.state]);
    verify(first);
    if (input.phase === 'preview') return { status: 'ok', ...extra, title: first.title, target: entry.publicInfo.label, path: loc.pathname, changes: [change], fingerprint };
    if (input.expectedFingerprint !== fingerprint) fail('changed');
    if (typeof input.marker !== 'string' || !/^[a-f0-9]{16,128}$/.test(input.marker)) fail('field');
    if (all(doc, `[${markerName}]`).some((node) => attr(node, markerName) === input.marker && node !== entry.node)) fail('changed');
    entry.node.setAttribute(markerName, input.marker);
    const marked = all(doc, `[${markerName}]`).filter((node) => attr(node, markerName) === input.marker);
    if (marked.length !== 1 || marked[0] !== entry.node) {
      entry.node.removeAttribute(markerName);
      fail('changed');
    }
    return { status: 'ok', ...extra, kind: entry.publicInfo.kind, label: entry.publicInfo.label };
  } catch (error) {
    return { status: ['access', 'layout', 'changed', 'not_found', 'field', 'handoff'].includes(error) ? error : 'layout' };
  }
}
