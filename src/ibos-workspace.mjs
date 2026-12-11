import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ibosWorkspacePage } from './ibos-workspace-page.mjs';
import { prepareFile, validDownloadName, validFilePath } from './ibos-workspace-files.mjs';

const runBrowser = promisify(execFile);
const token = () => randomBytes(16).toString('hex');
const unknown = Object.freeze({ status: 'unknown', message: 'The action may have occurred. Check iBOS manually before trying again.' });
const unavailable = Object.freeze({ status: 'layout', message: 'Ego Browser could not access this iBOS workspace.' });
const invalid = Object.freeze({ status: 'invalid', message: 'Invalid or cancelled workspace request.' });
const manual = 'Hand off this workspace to continue manually, or close it. Embedded apps, iframes and new windows may require manual interaction.';

function validInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { phase, entry, workspaceId, revision, operation, controlId, value, intent, expectedFingerprint } = input;
  const only = (...keys) => Object.keys(input).every(key => key === 'phase' || keys.includes(key));
  const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  if (phase === 'open') return only('entry') && [undefined, 'admin', 'dashboard'].includes(entry);
  if (typeof workspaceId !== 'string' || !/^[a-f0-9]{32}$/.test(workspaceId)) return false;
  if (['inspect', 'close', 'handoff'].includes(phase)) return only('workspaceId');
  if (!['preview', 'commit'].includes(phase) || !digest(revision) ||
      !only('workspaceId', 'revision', 'operation', 'controlId', 'value', 'intent', 'expectedFingerprint') ||
      (phase === 'commit' ? !digest(expectedFingerprint) : expectedFingerprint !== undefined) ||
      typeof intent !== 'string' || !intent.trim() || intent.length > 240 || /[\u0000-\u001f\u007f-\u009f]/.test(intent)) return false;
  if (['accept_dialog', 'dismiss_dialog'].includes(operation)) return controlId === undefined && value === undefined;
  if (typeof controlId !== 'string' || !/^c[1-9]\d{0,3}$/.test(controlId)) return false;
  if (operation === 'click') return value === undefined;
  if (operation === 'upload' || operation === 'export') return validFilePath(value);
  if (operation === 'check') return typeof value === 'boolean';
  if (operation === 'press') return ['Enter', 'Space', 'ArrowUp', 'ArrowDown', 'Escape', 'Tab'].includes(value);
  return ['fill', 'select'].includes(operation) && typeof value === 'string' && value.length <= 2000 &&
    (operation === 'fill' || !!value.trim()) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value);
}

// Serialized into Ego's Node process. Only readPage and the checkbox probe run in the DOM.
async function browserRound(taskSpace, readPage, safeName, { input, entry, spaceId, account, label, nonce, marker, stagedPath }) {
  const { createHash } = await import('node:crypto');
  const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const { phase, revision, controlId, operation, value, intent, expectedFingerprint } = input;
  const opening = phase === 'open';
  const inspecting = opening || phase === 'inspect';
  const entryUrl = entry === 'admin' ? 'https://ibos.id/admin' : 'https://ibos.id/';
  const atEntry = url => url === entryUrl || (entry === 'admin' && url === entryUrl + '/');
  const access = { status: 'access' };
  const changed = { status: 'changed' };
  const handoff = { status: 'handoff' };
  const normalize = text => typeof text === 'string' && text.length <= 256 ? text.replace(/\s+/g, ' ').trim() : '';
  function firstParty(raw) {
    if (typeof raw !== 'string' || raw.length > 8192 || !raw.startsWith('https://ibos.id/') || /[\s\\]/.test(raw)) return false;
    try {
      const url = new URL(raw);
      return url.origin === 'https://ibos.id' && !url.username && !url.password &&
        !/(?:^|[\/_.-])(?:o?auth(?:entication)?|log[ _-]?(?:in|out)|sign[ _-]?(?:in|out)|credentials?|password|otp|mfa)(?:$|[\/_.-])/i.test(decodeURIComponent(url.pathname));
    } catch { return false; }
  }

  async function identify(page) {
    await page.goto(entryUrl, { timeout: 12000, waitUntil: 'domcontentloaded' });
    const url = await page.url();
    if (!atEntry(url)) return '';
    const result = await page.evaluate(readPage, { phase: 'identity' });
    return result?.status === 'ok' && await page.url() === url ? normalize(result.account) : '';
  }

  let task;
  let dispatched = false;
  async function downloadFile(page, selector) {
    // A rejected wait must also be handled if the click fails or opens a popup.
    const observed = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
    dispatched = true;
    const receipt = await page.click(selector, { label: 'Download approved iBOS export' });
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return { status: 'unknown' };
    if (receipt.popups?.length || receipt.dialog || !firstParty(await page.url()) || (await page.info()).dialog) return handoff;
    const download = await observed;
    if (!firstParty(await page.url())) return handoff;
    if (!download) return { status: 'unknown' };
    const source = download.url();
    const name = download.suggestedFilename();
    const allowed = typeof source === 'string' && firstParty(source.startsWith('blob:') ? source.slice(5) : source);
    if (!allowed || !safeName(name)) {
      try { await download.cancel(); } catch { /* The round also discards temporary downloads. */ }
      return handoff;
    }
    await download.saveAs(stagedPath);
    if (await download.failure?.()) return { status: 'unknown' };
    if (download.url() !== source || download.suggestedFilename() !== name ||
        !firstParty(await page.url()) || (await page.info()).dialog) return handoff;
    return { status: 'ok', performed: 'export', name };
  }

  async function work(page) {
    if (opening) {
      account = await identify(page);
      if (!account) return access;
    }
    const url = await page.url();
    if (!firstParty(url)) return opening ? access : handoff;
    if (opening && !atEntry(url)) return access;
    // File previews only read the current tab. Commit rechecks the account in
    // an independent page before marking a control or dispatching anything.
    const filePreview = phase === 'preview' && (operation === 'upload' || operation === 'export');
    if (!opening && !filePreview) {
      // Page labels are permanent. Always use the handle Ego actually allocated.
      const probe = await task.newPage();
      let current;
      try { current = await identify(probe); }
      finally { await probe.close(); }
      if (!current) return access;
      if (current !== account || await page.url() !== url) return changed;
    }
    const path = new URL(url).pathname;
    const matches = result => result?.account === undefined || normalize(result.account) === account;
    const dialog = (await page.info()).dialog;
    if (await page.url() !== url) return changed;
    const isDialog = operation === 'accept_dialog' || operation === 'dismiss_dialog';
    const target = { revision, controlId, operation, value };
    let preview;
    if (dialog) {
      const { type, message } = dialog;
      if (!['confirm', 'alert'].includes(type) || typeof message !== 'string' || message.length > 1000 ||
          (dialog.url !== undefined && dialog.url !== url)) return handoff;
      const fingerprint = hash([spaceId, account, url, type, message]);
      const title = 'iBOS ' + type + ' dialog';
      if (inspecting) return { status: 'ok', account, title, path, revision: fingerprint, text: message,
        controls: [], dialog: { type, message } };
      if (!isDialog || revision !== fingerprint) return changed;
      preview = { title, path, fingerprint, target: message || title,
        changes: [{ label: title, to: operation === 'accept_dialog' ? 'Accept' : 'Dismiss' }] };
    } else {
      if (isDialog) return changed;
      const result = await page.evaluate(readPage, inspecting ? { phase: 'inspect' } : { ...target, phase: 'preview' });
      if (await page.url() !== url || !matches(result)) return changed;
      if (result?.status !== 'ok') return { status: result?.status };
      if (result.path !== path) return changed;
      if (inspecting) return { ...result, account };
      preview = result;
    }

    if (!preview.fingerprint || typeof preview.fingerprint !== 'string') return changed;
    const bound = hash([nonce, spaceId, entry, account, url, revision, controlId, operation, value, intent,
      preview.fingerprint, preview.title, preview.target, preview.changes]);
    if (phase === 'preview') return { status: 'ok', account, path, title: preview.title, target: preview.target,
      changes: preview.changes, fingerprint: bound };
    if (phase !== 'commit' || bound !== expectedFingerprint) return changed;

    const css = '[data-ibos-workspace-control="' + marker + '"]';
    const selector = 'loc=css:' + css;
    if (isDialog) {
      const fresh = (await page.info()).dialog;
      if (fresh?.type !== dialog.type || fresh.message !== dialog.message || fresh.url !== dialog.url) return changed;
    } else {
      const marked = await page.evaluate(readPage, { ...target, phase: 'mark', marker, expectedFingerprint: preview.fingerprint });
      if (marked?.status !== 'ok') return { status: marked?.status };
      if (!matches(marked) || await page.url() !== url) return changed;
      if (operation === 'upload' && marked.kind !== 'file') return changed;
      if (operation === 'export' && !['button', 'link'].includes(marked.kind)) return changed;
      if (operation === 'check') {
        const checked = await page.evaluate(({ selector, url }) => {
          if (location.href !== url) return null;
          const controls = document.querySelectorAll(selector);
          return controls.length === 1 ? controls[0].checked : null;
        }, { selector: css, url });
        if (typeof checked !== 'boolean') return changed;
        if (checked === value) return { status: 'ok', unchanged: true };
      }
    }
    if (await page.url() !== url) return changed;
    if (operation === 'export') return await downloadFile(page, selector);
    dispatched = true;
    let receipt;
    switch (operation) {
      case 'click':
      case 'check': receipt = await page.click(selector, { label: 'Click approved iBOS control' }); break;
      case 'upload': receipt = await page.setInputFiles('loc=css:input[type="file"]' + css, [stagedPath]); break;
      case 'fill': receipt = await page.fill(selector, value); break;
      case 'select': receipt = await page.selectOption(selector, { label: value }); break;
      case 'press': receipt = await page.press(selector, value); break;
      case 'accept_dialog': receipt = await page.acceptDialog(); break;
      case 'dismiss_dialog': receipt = await page.dismissDialog(); break;
      default: return changed;
    }
    if (!isDialog && (!receipt || typeof receipt !== 'object')) return { status: 'unknown' };
    if (receipt?.popups?.length || !firstParty(await page.url())) return { status: 'ok', performed: operation, manual: true };
    const next = receipt?.dialog || (await page.info()).dialog;
    return { status: 'ok', performed: operation, dialogPending: !!next, manual: !!next && !['alert', 'confirm'].includes(next.type) };
  }

  let result;
  try {
    task = await taskSpace(opening ? label : spaceId);
    if (task?.name !== undefined && task.name !== label) {
      task = undefined; // A recycled ID must never authorize finishing another space.
      return { status: 'not_found', gone: true };
    }
    if (!Number.isSafeInteger(task?.spaceId) || task.spaceId <= 0 || (!opening && task.spaceId !== spaceId)) {
      return { status: 'not_found', gone: true };
    }
    if (phase === 'close') {
      await task.finish({ keep: [] });
      return { status: 'ok' };
    }
    if (phase === 'handoff') {
      await task.handOff();
      return { status: 'ok' };
    }
    spaceId = task.spaceId;
    result = await work(task.page('p1'));
    if (opening && result.status === 'ok') result.spaceId = spaceId;
    return result;
  } catch {
    return { status: dispatched ? 'unknown' : 'layout' };
  } finally {
    if (opening && task && result?.status !== 'ok') {
      try { await task.finish({ keep: [] }); } catch { /* No working workspace to return. */ }
    }
  }
}

async function invoke(execute, config, signal) {
  const prefix = 'IBOS_WORKSPACE_' + token() + ' ';
  const script = `
const runRound = ${browserRound.toString()};
const result = await runRound(taskSpace, ${ibosWorkspacePage.toString()}, ${validDownloadName.toString()}, ${JSON.stringify(config)});
console.log(${JSON.stringify(prefix)} + JSON.stringify(result));`;
  const args = ['nodejs', '-e', script];
  const options = { shell: false, encoding: 'utf8', timeout: 45000, maxBuffer: 2 * 1024 * 1024, signal };
  const missing = e => e?.code === 'ENOENT' && !e.stdout && !e.stderr && !signal?.aborted;
  const failure = config.input.phase === 'commit' ? unknown : unavailable;
  try {
    let output;
    try { output = await execute('ego-browser', args, options); }
    catch (error) {
      if (!missing(error) || process.platform !== 'darwin') throw error;
      output = await execute(join(homedir(), '.local', 'bin', 'ego-browser'), args, options);
    }
    const lines = [output.stdout, output.stderr].filter(s => typeof s === 'string')
      .join('\n').split(/\r?\n/).filter(line => line.startsWith(prefix));
    if (lines.length !== 1 || (signal?.aborted && config.input.phase === 'commit')) return failure;
    const result = JSON.parse(lines[0].slice(prefix.length));
    if (result?.status === 'ok') {
      if (config.input.phase === 'commit' && result.performed !== config.input.operation &&
          !(config.input.operation === 'check' && result.unchanged === true)) return unknown;
      return result;
    }
    if (['access', 'changed', 'layout', 'not_found', 'field', 'handoff'].includes(result?.status)) return result;
    return failure;
  } catch (error) {
    if (missing(error)) return { status: 'layout', message: 'Ego Browser could not be found.' };
    return failure;
  }
}

export function createIbosWorkspace({ execute = runBrowser } = {}) {
  const sessions = new Map();
  // Ego manages one shared browser download setting across task spaces.
  let exporting = false;
  return async function run(input, { signal } = {}) {
    try {
      if (!validInput(input) || signal?.aborted) return invalid;
      input = JSON.parse(JSON.stringify(input));
      if (!validInput(input)) return invalid;
    } catch { return invalid; }

    const { phase, expectedFingerprint, operation, value } = input;
    const opening = phase === 'open';
    const ending = phase === 'handoff' || phase === 'close';
    const workspaceId = opening ? token() : input.workspaceId;
    if (opening) {
      if (sessions.size >= 5) return { status: 'busy', message: 'Close or hand off an iBOS workspace before opening another.' };
      // Reserve capacity before launching the CLI, even for simultaneous opens.
      sessions.set(workspaceId, { entry: input.entry ?? 'admin', label: 'ibos-workspace-' + token(), pending: new Map() });
    }
    const session = sessions.get(workspaceId);
    if (!session) return { status: 'not_found', message: 'This iBOS workspace is no longer available.' };
    if (session.busy) return { status: 'busy', message: 'This iBOS workspace is busy.' };
    if (!ending && session.manual) return { status: 'handoff', message: manual };

    const exportCommit = operation === 'export' && phase === 'commit';
    if (exportCommit && exporting) return { status: 'busy', message: 'Another workspace is downloading a file.' };
    if (exportCommit) exporting = true;
    session.busy = true;
    let file;
    try {
      // The MCP layer obtains human approval. Bind its preview to this session and
      // consume it before dispatch, including on timeout or an ambiguous receipt.
      let pending;
      if (phase === 'preview') pending = { nonce: token(), operation };
      if (phase === 'commit') {
        pending = session.pending.get(expectedFingerprint);
        session.pending.delete(expectedFingerprint);
        if (!pending || pending.operation !== operation) return { status: 'changed' };
      }
      let nonce = pending?.nonce;
      if (operation === 'upload' || operation === 'export') {
        if (phase === 'commit' && pending.identity?.path !== value) return { status: 'changed' };
        try {
          file = await prepareFile(operation, value, phase === 'commit', pending.identity);
        } catch {
          return phase === 'commit' ? { status: 'changed' } : invalid;
        }
        // Bind the local identity to the nonce without sending the source
        // path, destination directory, or file contents to the browser.
        nonce = createHash('sha256').update(JSON.stringify([nonce, file.identity])).digest('hex');
        if (phase === 'preview') pending.identity = file.identity;
        if (signal?.aborted) return invalid;
      }
      const result = await invoke(execute, {
        input: file ? { ...input, value: undefined } : input, stagedPath: file?.stagedPath,
        entry: session.entry, spaceId: session.spaceId, account: session.account,
        label: session.label, nonce, marker: phase === 'commit' ? token() : undefined,
      }, signal);
      if (result.gone) sessions.delete(workspaceId);
      if (result.status !== 'ok') {
        if (result.status === 'unknown') {
          session.pending.clear();
          return unknown;
        }
        if (result.status === 'handoff') {
          if (exportCommit) {
            session.pending.clear();
            session.manual = true;
          }
          return { status: 'handoff', message: manual };
        }
        return { status: result.status, ...(result.message ? { message: result.message } : {}) };
      }
      if (ending) {
        sessions.delete(workspaceId);
        return { status: 'ok', message: phase === 'close' ? 'Workspace closed.' : 'Workspace handed off in Ego Browser.' };
      }
      if (phase === 'commit') {
        session.pending.clear();
        session.manual = !!result.manual;
        if (exportCommit) {
          try {
            const artifact = await file.publish(result.name);
            return { status: 'ok', artifact, message: 'The approved iBOS export was saved locally.' };
          } catch {
            // The click already happened. A failed local save cannot justify a retry.
            return unknown;
          }
        }
        const action = input.operation.replace('_', ' ');
        const message = result.unchanged ? 'The control was already in the requested state. No click was needed.'
          : operation === 'upload' ? 'The file was attached. The site may upload it automatically. Form submission requires separate approval.'
          : 'The approved ' + action + ' was performed.';
        const followup = result.manual ? manual : result.dialogPending
          ? 'Inspect the browser dialog and request separate approval to answer it.'
          : 'Inspect iBOS to verify the workflow result.';
        return { status: 'ok', message: message + ' ' + followup };
      }
      if (phase === 'preview') {
        if (file) result.changes = [{ label: result.target, to: file.change }];
        if (session.pending.size >= 100) session.pending.delete(session.pending.keys().next().value);
        session.pending.set(result.fingerprint, pending);
        return result;
      }
      const { spaceId, ...view } = result;
      if (opening) {
        if (!Number.isSafeInteger(spaceId) || spaceId <= 0 || !view.account ||
            [...sessions.values()].some(other => other.spaceId === spaceId)) return unavailable;
        session.spaceId = spaceId;
        session.account = view.account;
      }
      return { ...view, workspaceId };
    } finally {
      if (file) {
        try { await file.cleanup(); } catch { /* Never expose local filesystem errors. */ }
      }
      if (exportCommit) exporting = false;
      session.busy = false;
      if (opening && !session.spaceId) sessions.delete(workspaceId);
    }
  };
}
