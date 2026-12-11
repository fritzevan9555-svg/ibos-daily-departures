import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import { bulkApprovalMessage, bulkLabel, bulkLimit, bulkResult, splitBatch, validPreview } from './ibos-confirmation.mjs';

const toolName = 'apply_ibos_bulk_actions';
const lifetimeMs = 5 * 60 * 1000;
const maximumPlans = 100;
const excludedSection = /[\/_-](?:new|edit|delete|remove|action|create|add|logout|login|signin|signout|account|profile|users?|password|auth|settings)(?:view|s|[\/_-]|$)/i;
const excludedField = /^confirmed$|(?:^|[^a-z])(?:files?|otp)(?:[^a-z]|$)|file(?:name|path|data)|attachment|password|passwd|passphrase|passcode|secret|token|csrf|cookie|session|credential|upload|api[ _-]?key|private[ _-]?key|authorization|one[ _-]?time[ _-]?code/i;
const noUrl = (value) => !/:\/\/|^\s*(?:\/\/|(?:data|javascript|file):)/i.test(value);
const plain = z.string().min(1).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/).refine((value) => !!value.trim() && noUrl(value));
const textValue = z.string().max(2000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/).refine(noUrl);
const field = z.strictObject({
  name: plain.max(200).refine((name) => !excludedField.test(name.trim()), 'Use a standard, non-sensitive form field.'),
  value: z.union([textValue, z.boolean(), z.array(textValue).max(100)]),
});
const action = z.strictObject({
  section: z.string().max(256).regex(/^\/admin\/(?:[a-zA-Z0-9_-]+\/)+$/).refine((path) => !excludedSection.test(path)),
  page: z.number().int().min(0).max(1000000).optional(),
  operation: z.enum(['create', 'edit', 'delete']),
  recordId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
  fields: z.array(field).max(100).optional(),
}).refine(({ operation, recordId, fields = [] }) =>
  (operation === 'create') === (recordId === undefined) &&
  (operation === 'delete') === (fields.length === 0) &&
  new Set(fields.map(({ name }) => name)).size === fields.length,
  'Use an ID only for edit or delete, and unique fields only for create or edit.');

function actionKey({ section, recordId, fields = [] }) {
  if (recordId !== undefined) return JSON.stringify([section, recordId]);
  // Neither the originating list page nor field order distinguishes two creates.
  const values = fields.map(({ name, value }) => [name, Array.isArray(value) ? value.toSorted() : value]);
  values.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return JSON.stringify([section, values]);
}

const schema = z.strictObject({
  actions: z.array(action).min(1).max(12, 'Split the request into batches of at most 12 actions.'),
  intent: plain.max(240).describe('Briefly describe the purpose of the complete batch.'),
}).refine(({ actions }) => new Set(actions.map(actionKey)).size === actions.length,
  'Remove duplicate actions and repeated edits or deletes of the same record.');

const tooLarge = Object.freeze({ status: 'too_large', message: splitBatch });
const invalid = Object.freeze({ status: 'invalid' });

export function registerIbosBulkTool(server, submit, capabilities) {
  server.registerTool(toolName, {
    description: 'Preview 1–12 standard iBOS creates, edits or deletes for one approval. Discover sections and inspect forms first. Supply record IDs for edits and deletes, and fields for creates and edits. Actions run in order without retries or rollback. ok means all succeeded, partial means rejected or unstarted actions, unknown means check iBOS before retrying. Reconcile by one-based index.',
    inputSchema: schema,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, (input, ctx) => {
    if (Buffer.byteLength(JSON.stringify(input)) > bulkLimit) return { isError: true, content: [{ type: 'text', text: splitBatch }] };
    return submit(toolName, input, ctx, capabilities(ctx));
  });
}

export function createIbosBulk(runIbosForm) {
  if (typeof runIbosForm !== 'function') throw new TypeError('A browser runner is required');
  const plans = new Map();
  const activeTargets = new Set();

  function consume(id) {
    const plan = plans.get(id);
    if (plan) {
      plans.delete(id);
      clearTimeout(plan.timer);
      plan.signal?.removeEventListener('abort', plan.discard);
    }
    return plan;
  }

  async function prepare(args, snapshot, signal) {
    const now = Date.now();
    for (const [id, entry] of plans) if (entry.expires <= now) consume(id);
    if (plans.size >= maximumPlans) return { status: 'busy' };
    const changes = [];
    const bindings = [];
    const targets = new Set();
    let account;
    for (const [i, action] of args.actions.entries()) {
      if (signal?.aborted) return invalid;
      const row = { ...action, fields: action.fields ?? [] };
      const live = await runIbosForm({ ...structuredClone(row), phase: 'preview' }, { signal });
      if (signal?.aborted || live?.status !== 'ok') return invalid;
      if (Buffer.byteLength(JSON.stringify(live.changes ?? [])) > bulkLimit) return tooLarge;
      if (!validPreview(live, row)) return invalid;
      account ??= live.account;
      if (account !== live.account) return invalid;
      // Different spellings of option labels can resolve to the same live create.
      const targetFields = row.fields.map(({ name }, j) => ({ name, value: live.changes[j].to }));
      const target = JSON.stringify([account, actionKey({ ...row, fields: targetFields })]);
      if (targets.has(target)) return invalid;
      targets.add(target);
      bindings.push(live.fingerprint);
      const fields = live.changes.map(({ label, from, to }) =>
        structuredClone(from === undefined ? { label, to } : { label, from, to }));
      changes.push({ label: bulkLabel(row, i), to: { title: live.title, target: live.target, fields } });
    }
    const fingerprint = randomUUID();
    const preview = { status: 'ok', account, title: 'iBOS bulk actions', target: args.intent, changes, fingerprint };
    if (Buffer.byteLength(bulkApprovalMessage(args, preview)) > bulkLimit) return tooLarge;

    // Other concurrent previews may have filled the remaining slots.
    if (plans.size >= maximumPlans) return { status: 'busy' };
    const discard = () => consume(fingerprint);
    const timer = setTimeout(discard, lifetimeMs).unref();
    plans.set(fingerprint, { snapshot, account, bindings, targets, expires: Date.now() + lifetimeMs, timer, signal, discard });
    signal?.addEventListener('abort', discard, { once: true });
    return preview;
  }

  async function commit(plan, signal) {
    const { actions } = JSON.parse(plan.snapshot);
    const outcomes = actions.map(() => 'not_started');
    for (const [i, action] of actions.entries()) {
      if (signal?.aborted || plan.signal?.aborted) break;
      // The standard form fingerprint binds the account, live DOM and exact
      // requested values. The form driver rechecks it before touching the form.
      const expectedFingerprint = plan.bindings[i];
      try {
        const result = await runIbosForm({ ...action, fields: action.fields ?? [], phase: 'commit', expectedFingerprint }, { signal });
        if ((result?.account !== undefined && result.account !== plan.account) ||
            (result?.fingerprint !== undefined && result.fingerprint !== expectedFingerprint)) {
          outcomes[i] = 'unknown';
          break;
        }
        if (result?.status === 'ok') outcomes[i] = 'success';
        else if (result?.status === 'invalid') outcomes[i] = 'rejected';
        else {
          // These statuses are emitted only before submission. Stop on drift
          // or loss of access even when the current rejection is certain.
          outcomes[i] = ['changed', 'access', 'field', 'not_found', 'layout'].includes(result?.status) ? 'rejected' : 'unknown';
          break;
        }
      } catch {
        outcomes[i] = 'unknown';
        break;
      }
    }
    return bulkResult(actions, outcomes);
  }

  return async function runBulk(input, { signal } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid;
    const { phase, expectedFingerprint, ...args } = input;
    // Consume synchronously, including on a malformed or cancelled retry.
    const plan = phase === 'commit' ? consume(expectedFingerprint) : undefined;
    if (phase === 'commit') {
      if (!plan || plan.expires <= Date.now() || plan.signal?.aborted) return invalid;
    } else if (phase !== 'preview' || Object.hasOwn(input, 'expectedFingerprint')) return invalid;
    const parsed = schema.safeParse(args);
    if (!parsed.success) return invalid;
    const snapshot = JSON.stringify(parsed.data);
    if (Buffer.byteLength(snapshot) > bulkLimit) return tooLarge;
    if (plan) {
      if (plan.snapshot !== snapshot) return invalid;
      if ([...plan.targets].some(target => activeTargets.has(target))) {
        return bulkResult(parsed.data.actions, parsed.data.actions.map(() => 'not_started'));
      }
      for (const target of plan.targets) activeTargets.add(target);
      try { return await commit(plan, signal); }
      finally { for (const target of plan.targets) activeTargets.delete(target); }
    }
    try { return await prepare(parsed.data, snapshot, signal); }
    catch { return invalid; }
  };
}
