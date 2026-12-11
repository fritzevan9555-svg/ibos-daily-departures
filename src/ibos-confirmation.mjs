import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { acceptedContent, createRequestStateCodec, inputRequired, inputResponse } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { isWorkspaceId, workspaceHandoff } from './ibos-workspace-mcp.mjs';
import { validDownloadName, validFilePath } from './ibos-workspace-files.mjs';

const lifetimeMs = 4 * 60 * 1000;
const maximumPending = 100;
const requestedSchema = z.object({ confirmed: z.boolean().meta({ title: 'Approve this iBOS action' }) });
const acceptedSchema = z.strictObject({ confirmed: z.boolean() });
const failure = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });
const declined = 'The iBOS action was not approved or the approval is no longer valid. No submission was started.';
const unknown = 'iBOS did not confirm the result. Check iBOS before attempting again.';
const workspaceUnknown = 'The browser could not confirm the action. Use inspect_ibos_workspace to check the current state before retrying.';
const workspacePreviewFailed = 'The iBOS workspace action could not be safely previewed. No approval was requested.';
const workspaceCommitFailures = {
  changed: 'The iBOS account, page, or target changed after approval. Inspect the workspace before requesting approval again.',
  access: 'iBOS workspace access changed or is unavailable. Check the current account in Ego Browser.',
  not_found: 'The iBOS workspace or target is no longer available. Inspect the workspace before attempting again.',
  field: 'The iBOS control no longer accepts the approved action. Inspect the workspace before attempting again.',
  layout: 'The iBOS page could not be accessed. Inspect the workspace before attempting again.',
  invalid: 'The iBOS workspace action was rejected. Inspect the workspace before attempting again.',
  busy: 'The iBOS workspace is busy. Inspect it before requesting a new approval.',
  handoff: workspaceHandoff,
};

function hasFormCapability(capabilities) {
  const elicitation = capabilities?.elicitation;
  if (!elicitation || typeof elicitation !== 'object' || Array.isArray(elicitation)) return false;
  return (elicitation.form && typeof elicitation.form === 'object' && !Array.isArray(elicitation.form)) ||
    (!Object.hasOwn(elicitation, 'form') && !Object.hasOwn(elicitation, 'url'));
}

// Encode browser-provided strings as JSON literals. Escaping Markdown and URL
// punctuation also prevents a host from turning untrusted text into links.
function quote(value) {
  if (Array.isArray(value)) return `[${value.map(quote).join(', ')}]`;
  return JSON.stringify(value).replace(/[<>\[\]`\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/:\/\//g, '\\u003a//');
}

function validText(value, max = 2000) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function validValue(value) {
  const text = (part) => typeof part === 'string' && part.length <= 4000;
  return typeof value === 'boolean' || text(value) ||
    (Array.isArray(value) && value.length <= 100 && value.every(text));
}

function validChange(change) {
  return change && typeof change === 'object' && validText(change.label, 512) &&
    Object.hasOwn(change, 'to') && validValue(change.to) &&
    (!Object.hasOwn(change, 'from') || validValue(change.from));
}

export function bulkLabel(action, index) {
  const id = action.recordId === undefined ? '' : ` Record ID: ${action.recordId}`;
  const page = action.page === undefined ? '' : ` Page: ${action.page}`;
  return `${index + 1}. ${action.operation} ${action.section}${id}${page}`;
}

export function validPreview(preview, args, workspace = false) {
  if (preview?.status !== 'ok' || !validText(preview.account, 256) ||
      !validText(preview.title, 512) || !validText(preview.target, 1000) ||
      !validText(preview.fingerprint, 256) || !Array.isArray(preview.changes)) return false;
  if (Array.isArray(args.actions)) {
    return preview.changes.length === args.actions.length && args.actions.every((action, i) => {
      const change = preview.changes[i];
      const row = change?.to;
      return change?.label === bulkLabel(action, i) && validText(row?.title, 512) &&
        validText(row.target, 1000) && Array.isArray(row.fields) &&
        row.fields.length === (action.fields?.length ?? 0) && row.fields.every(validChange);
    });
  }
  return (workspace ? preview.changes.length <= 1 : preview.changes.length === args.fields.length) &&
    preview.changes.every(validChange);
}

export const bulkLimit = 12 * 1024;
export const splitBatch = 'This batch is too large to review exactly. Split it into smaller batches.';

export function bulkApprovalMessage(args, preview) {
  const lines = [
    `Review all ${args.actions.length} iBOS actions before approving. Actions run in order without rollback.`,
    'Site: ibos.id', `Account: ${quote(preview.account)}`, `Purpose: ${quote(args.intent)}`,
  ];
  if (args.actions.some(({ section }) => section === '/admin/scheduleview/')) {
    lines.push('Time zone: WIB (Asia/Jakarta), 24-hour time');
  }
  for (const [i, { label, to }] of preview.changes.entries()) {
    const parts = [label, `Title: ${quote(to.title)}`, `Target: ${quote(to.target)}`];
    for (const [j, change] of to.fields.entries()) {
      const { name, value } = args.actions[i].fields[j];
      const field = { name, label: change.label };
      if (Object.hasOwn(change, 'from')) field.from = change.from;
      if (JSON.stringify(value) !== JSON.stringify(change.to)) field.requested = value;
      field.to = change.to;
      parts.push(`{${Object.entries(field).map(([key, part]) => `"${key}": ${quote(part)}`).join(', ')}}`);
    }
    lines.push(parts.join(' | '));
  }
  return lines.join('\n');
}

// Only expose identifiers from the approved input and known, per-row outcomes.
export function bulkResult(actions, outcomes) {
  const items = actions.map(({ section, operation, recordId }, i) => {
    const item = { index: i + 1, section, operation, outcome: outcomes[i] };
    if (recordId !== undefined) item.recordId = recordId;
    return item;
  });
  if (outcomes.includes('unknown')) return { status: 'unknown', items, message: unknown };
  if (outcomes.some((value) => value !== 'success')) {
    return { status: 'partial', items, message: 'Some actions were rejected or not started. Review each outcome. Completed actions were not rolled back.' };
  }
  return { status: 'ok', items };
}

function safeBulkResult(actions, result) {
  if (!Array.isArray(result?.items) || result.items.length !== actions.length) return failure(unknown);
  const outcomes = [];
  for (const [i, action] of actions.entries()) {
    const item = result.items[i];
    if (item?.index !== i + 1 || item.section !== action.section || item.operation !== action.operation ||
        item.recordId !== action.recordId || !['success', 'rejected', 'unknown', 'not_started'].includes(item.outcome)) return failure(unknown);
    outcomes.push(item.outcome);
  }
  const safe = bulkResult(actions, outcomes);
  if (safe.status !== result.status) return failure(unknown);
  return { ...(safe.status === 'ok' ? {} : { isError: true }),
    content: [{ type: 'text', text: JSON.stringify(safe) }], structuredContent: safe };
}

function safePathname(value) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  const [path] = value.split(/[?#]/, 1);
  if (/^\/(?:[a-zA-Z0-9._~-]+\/)*[a-zA-Z0-9._~-]*$/.test(path) && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return path;
}

function approvalMessage(args, preview, workspace) {
  const lines = [
    'Review this iBOS action before approving.',
    'Site: ibos.id',
    `Account: ${quote(preview.account)}`,
  ];
  if (workspace) {
    const path = safePathname(preview.path);
    if (path !== undefined) lines.push(`Page: ${quote(path)}`);
    lines.push(
      `Title: ${quote(preview.title)}`,
      `Target: ${quote(preview.target)}`,
      `Operation: ${quote(args.operation)}`,
      `Purpose: ${quote(args.intent)}`,
    );
    if (args.value !== undefined) lines.push(`Requested value: ${quote(args.value)}`);
  } else {
    lines.push(
      `Section: ${quote(args.section)}`,
      `Operation: ${quote(args.operation)}`,
      `Title: ${quote(preview.title)}`,
      `Target: ${quote(preview.target)}`,
    );
    if (args.recordId !== undefined) lines.push(`Record ID: ${quote(args.recordId)}`);
    if (args.section === '/admin/scheduleview/') lines.push('Time zone: WIB (Asia/Jakarta), 24-hour time');
  }
  if (preview.changes.length) lines.push(workspace ? 'Previewed change (JSON):' : 'Fields and values (JSON):');
  for (const change of preview.changes) {
    const parts = [`"label": ${quote(change.label)}`];
    if (Object.hasOwn(change, 'from')) parts.push(`"from": ${quote(change.from)}`);
    parts.push(`"to": ${quote(change.to)}`);
    lines.push(`{${parts.join(', ')}}`);
  }
  return lines.join('\n');
}

export function createIbosConfirmation(runAction) {
  if (typeof runAction !== 'function') throw new TypeError('A browser runner is required');
  const codec = createRequestStateCodec({ key: randomBytes(32), ttlSeconds: lifetimeMs / 1000,
    bind: (ctx) => ctx.mcpReq.method });
  const pending = new Map();
  const preparing = new Set();
  const committing = new Set();

  function remove(id) {
    const entry = pending.get(id);
    if (!entry) return undefined;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal.removeEventListener('abort', entry.onAbort);
    return entry;
  }

  function cleanExpired(now) {
    for (const [id, entry] of pending) if (entry.expires <= now || entry.signal.aborted) remove(id);
  }

  async function submit(toolName, args, ctx, clientCapabilities) {
    const signal = ctx.mcpReq.signal;
    const state = ctx.mcpReq.requestState();
    const response = inputResponse(ctx.mcpReq.inputResponses, 'approval');
    const workspace = isWorkspaceId(args.workspaceId);
    const bulk = Array.isArray(args.actions);
    const snapshot = JSON.stringify(args);
    if (bulk) args = JSON.parse(snapshot);
    // A trip and a generic create can describe the same operation.
    const key = bulk ? JSON.stringify(args.actions) : snapshot;
    cleanExpired(Date.now());

    if (state !== undefined || response.kind !== 'missing' || ctx.mcpReq.inputResponses !== undefined) {
      if (!state || typeof state !== 'object' || typeof state.id !== 'string') return failure(declined);
      // The verification hook has already consumed this nonce synchronously.
      const entry = state.entry;
      if (!entry || entry.expires <= Date.now() || signal.aborted || entry.signal.aborted ||
          entry.toolName !== toolName || entry.snapshot !== snapshot || !hasFormCapability(clientCapabilities) ||
          ctx.mcpReq.droppedInputResponseKeys?.length ||
          !Object.hasOwn(ctx.mcpReq.inputResponses ?? {}, 'approval')) return failure(declined);
      const content = acceptedContent(ctx.mcpReq.inputResponses, 'approval', acceptedSchema);
      if (response.kind !== 'elicit' || response.action !== 'accept' || content?.confirmed !== true) return failure(declined);
      if (committing.has(entry.key)) return failure('An identical iBOS action is already being submitted. Check iBOS before attempting again.');
      committing.add(entry.key);
      try {
        if (signal.aborted) return failure(declined);
        const result = await runAction({ ...JSON.parse(entry.snapshot), phase: 'commit', expectedFingerprint: entry.fingerprint }, { signal });
        if (bulk) return safeBulkResult(args.actions, result);
        if (workspace) {
          if (result?.status !== 'ok') return failure(Object.hasOwn(workspaceCommitFailures, result?.status)
            ? workspaceCommitFailures[result.status] : workspaceUnknown);
          const safeResult = {
            status: 'ok',
            message: 'The browser completed the approved UI interaction. Use inspect_ibos_workspace to verify the resulting state before reporting a save or taking another action.',
          };
          if (args.operation === 'export') {
            const artifact = result.artifact;
            if (!validFilePath(artifact?.path) || !validDownloadName(artifact.name) ||
                !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 ||
                resolve(artifact.path) !== resolve(args.value, artifact.name)) return failure(workspaceUnknown);
            safeResult.artifact = { path: artifact.path, name: artifact.name, bytes: artifact.bytes };
            safeResult.message = 'The approved iBOS export was saved locally.';
          } else if (args.operation === 'upload') {
            safeResult.message = 'The file was attached. The site may upload it automatically. Inspect iBOS before approving any form submission.';
          }
          return { content: [{ type: 'text', text: JSON.stringify(safeResult) }], structuredContent: safeResult };
        }
        if (result?.status !== 'ok') {
          const messages = {
            changed: 'The iBOS account or form changed after approval. No submission was started.',
            access: 'iBOS access changed or is unavailable. No submission was started.',
            not_found: 'The iBOS record is no longer available. No submission was started.',
            field: 'The iBOS form fields are no longer valid. No submission was started.',
            layout: 'The iBOS form could not be accessed. No submission was started.',
            invalid: 'The iBOS form rejected the action. Check iBOS before attempting again.',
          };
          return failure(Object.hasOwn(messages, result?.status) ? messages[result.status] : unknown);
        }
        const safeResult = { status: 'ok' };
        if (typeof result.message === 'string' && result.message.length <= 2000) safeResult.message = result.message;
        return { content: [{ type: 'text', text: JSON.stringify(safeResult) }], structuredContent: safeResult };
      } catch {
        return failure(workspace ? workspaceUnknown : unknown);
      } finally {
        committing.delete(entry.key);
      }
    }

    if (signal.aborted) return failure(declined);
    if (bulk && !hasFormCapability(clientCapabilities)) return failure('Bulk actions require a client that supports iBOS approval forms.');
    if (!hasFormCapability(clientCapabilities)) return failure(workspace
      ? `This client cannot present an iBOS approval form. ${workspaceHandoff}`
      : 'This client cannot present an iBOS approval form. Use prepare_ibos_trip for a manual trip handoff.');
    if (pending.size + preparing.size >= maximumPending || preparing.has(key) || committing.has(key) ||
        [...pending.values()].some((entry) => entry.key === key)) return failure('An iBOS action is already pending or the approval queue is full.');
    preparing.add(key);
    try {
      const preview = await runAction({ ...JSON.parse(snapshot), phase: 'preview' }, { signal });
      if (signal.aborted) return failure(declined);
      if (!validPreview(preview, args, workspace)) {
        if (bulk) return failure(preview?.status === 'too_large' ? splitBatch :
          'The complete iBOS batch could not be safely previewed. No approval was requested.');
        if (workspace) return failure(preview?.status === 'handoff' ? workspaceHandoff : workspacePreviewFailed);
        return failure('The iBOS form could not be safely previewed. No approval was requested.');
      }
      const message = bulk ? bulkApprovalMessage(args, preview) : approvalMessage(args, preview, workspace);
      if (bulk && Buffer.byteLength(message) > bulkLimit) return failure(splitBatch);
      const expires = Date.now() + lifetimeMs;
      cleanExpired(Date.now());
      if (pending.size >= maximumPending) return failure('The iBOS approval queue is full.');
      const id = randomUUID();
      const onAbort = () => remove(id);
      const timer = setTimeout(onAbort, lifetimeMs).unref();
      pending.set(id, { toolName, snapshot, key, fingerprint: preview.fingerprint, expires, signal, onAbort, timer });
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const requestState = await codec.mint({ id }, ctx);
        if (signal.aborted || !pending.has(id) || expires <= Date.now()) {
          remove(id);
          return failure(declined);
        }
        return inputRequired({ requestState, inputRequests: { approval: inputRequired.elicit({
          message, requestedSchema,
        }) } });
      } catch {
        remove(id);
        return failure('The iBOS approval form could not be prepared. No submission was started.');
      }
    } catch {
      return failure(workspace ? workspacePreviewFailed : 'The iBOS form could not be safely previewed. No approval was requested.');
    } finally {
      preparing.delete(key);
    }
  }

  async function verify(state, ctx) {
    const payload = await codec.verify(state, ctx);
    if (!payload || typeof payload.id !== 'string') throw new Error('Invalid approval');
    // Consume before the SDK validates or invokes the tool handler, so even
    // malformed, cross-tool, and concurrent retries cannot reuse approval.
    const entry = remove(payload.id);
    if (!entry || entry.expires <= Date.now() || entry.signal.aborted) throw new Error('Invalid approval');
    return { id: payload.id, entry };
  }

  return { serverOptions: { inputRequired: { legacyShim: true, roundTimeoutMs: lifetimeMs }, requestState: { verify } }, submit };
}
