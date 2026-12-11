import { CLIENT_CAPABILITIES_META_KEY, McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import { listIbosAdminSections, prepareIbosTrip } from './ibos-admin.mjs';
import { createIbosBulk, registerIbosBulkTool } from './ibos-bulk.mjs';
import { formatLiveReport, getLiveDepartures } from './live-departures.mjs';
import { validateDate } from './dates.mjs';
import { createIbosConfirmation } from './ibos-confirmation.mjs';
import { runIbosForm as defaultRunner } from './ibos-form-workflow.mjs';
import { registerIbosSearchTool } from './ibos-search.mjs';
import { createIbosWorkspace } from './ibos-workspace.mjs';
import { isWorkspaceId, registerIbosWorkspaceTools } from './ibos-workspace-mcp.mjs';

const excludedSection = /[\/_-](?:new|edit|delete|remove|action|create|add|logout|login|signin|signout|account|profile|users?|password|auth|settings)(?:view|s|[\/_-]|$)/i;
const section = z.string().max(256).regex(/^\/admin\/(?:[a-zA-Z0-9_-]+\/)+$/)
  .refine((path) => !excludedSection.test(path), 'Use a section returned by list_ibos_admin_sections.');
const page = z.number().int().min(0).max(1000000).optional();
const operation = z.enum(['create', 'edit', 'delete']);
const recordId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional().describe('Stable ID from browse_ibos_admin, required for edit and delete.');
const fieldName = z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/);
const fieldValue = z.string().max(2000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/);
const field = z.strictObject({
  name: fieldName,
  value: z.union([fieldValue, z.boolean(), z.array(fieldValue).max(100)]),
});
const fields = z.array(field).max(100);
const errorResult = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

function validTarget({ operation, recordId }) {
  return operation === 'create' ? recordId === undefined : recordId !== undefined;
}

function validFields(items) {
  const names = new Set();
  for (const item of items) {
    if (!item.name.trim() || names.has(item.name) ||
        /^(?:confirmed|file)$|password|passwd|passphrase|passcode|secret|token|csrf|cookie|session|credential|upload|api[ _-]?key|private[ _-]?key|authorization|one.time.code/i.test(item.name)) return false;
    names.add(item.name);
  }
  return true;
}

export function createLiveMcp(runIbosForm = defaultRunner, runWorkspace = createIbosWorkspace()) {
    if (typeof runIbosForm !== 'function' || typeof runWorkspace !== 'function') {
      throw new TypeError('A browser runner is required');
    }
    const runIbosBulk = createIbosBulk(runIbosForm);
    const runApprovedAction = (input, options) => {
      if (Array.isArray(input.actions)) return runIbosBulk(input, options);
      if (isWorkspaceId(input.workspaceId)) return runWorkspace(input, options);
      return runIbosForm(input, options);
    };
    const { serverOptions, submit } = createIbosConfirmation(runApprovedAction);
    const server = new McpServer({ name: 'ibos-daily-departures', version: '0.5.0' }, serverOptions);
    server.registerTool('list_live_departures', {
      description: 'Read daily iBOS departure times, routes, passenger counts, and capacity using the local Ego Browser session.',
      inputSchema: z.strictObject({
        date: z.iso.date().optional().describe('Calendar date in YYYY-MM-DD format. Defaults to today in Asia/Jakarta.'),
      }),
      outputSchema: z.object({
        mode: z.literal('live'),
        date: z.string(),
        timezone: z.literal('Asia/Jakarta'),
        sourceUrl: z.string(),
        departures: z.array(z.object({
          departureTime: z.string(),
          route: z.string(),
          passengers: z.number(),
          capacity: z.number(),
        })),
        totals: z.object({ departures: z.number(), passengers: z.number(), capacity: z.number() }),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    }, async ({ date }) => {
      try {
        const result = await getLiveDepartures(date);
        return { content: [{ type: 'text', text: formatLiveReport(result) }], structuredContent: result };
      } catch (error) {
        return { content: [{ type: 'text', text: error.message }], isError: true };
      }
    });
    server.registerTool('list_ibos_admin_sections', {
      description: 'List visible iBOS admin navigation sections for the current account. Visibility does not establish write permissions.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    }, async () => {
      try {
        const result = await listIbosAdminSections();
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { content: [{ type: 'text', text: error.message }], isError: true };
      }
    });
    server.registerTool('prepare_ibos_trip', {
      description: 'Prepare a trip draft in Ego Browser for the user to review and save. Route and crew must match current option labels.',
      inputSchema: z.strictObject({
        date: z.string().describe('Calendar date in YYYY-MM-DD format.'),
        time: z.string().describe('24-hour time in HH:mm or HH:mm:ss format.'),
        route: z.string().describe('Exact visible route option label.'),
        crewRows: z.string().describe('Exact visible crew rows option label.'),
        description: z.string().max(2000).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }, async (input) => {
      try {
        const result = await prepareIbosTrip(input);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { content: [{ type: 'text', text: error.message }], isError: true };
      }
    });
    const readForm = async (phase, input, ctx) => {
      try {
        const result = await runIbosForm({ ...input, phase }, { signal: ctx.mcpReq.signal });
        if (!result || result.status !== 'ok') return errorResult('Could not read the requested iBOS section or form. Check access and try again.');
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch {
        return errorResult('Could not read the requested iBOS section or form. Check access and try again.');
      }
    };
    server.registerTool('browse_ibos_admin', {
      description: 'List records in an iBOS admin section. First discover canonical section paths using list_ibos_admin_sections. Page is zero-based.',
      inputSchema: z.strictObject({ section, page }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    }, (input, ctx) => readForm('list', input, ctx));
    server.registerTool('inspect_ibos_form', {
      description: 'Inspect the actual form for a create, edit, or delete action. Discover the section and record first using list_ibos_admin_sections and browse_ibos_admin.',
      inputSchema: z.strictObject({ section, page, operation, recordId }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    }, async (input, ctx) => {
      if (!validTarget(input)) return errorResult('Invalid iBOS section, operation, or record ID.');
      return readForm('inspect', input, ctx);
    });
    const capabilities = (ctx) => ctx.mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
    server.registerTool('save_ibos_trip', {
      description: 'Create an iBOS trip after the user reviews and approves the actual form. Use 24-hour WIB time and exact visible route and crew option labels.',
      inputSchema: z.strictObject({
        date: z.string().describe('Calendar date in YYYY-MM-DD format.'),
        time: z.string().describe('24-hour WIB time in HH:mm or HH:mm:ss format.'),
        route: z.string().min(1).max(200),
        crewRows: z.string().min(1).max(200),
        description: z.string().max(2000).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    }, async (input, ctx) => {
      try { validateDate(input.date); } catch { return errorResult('Date must be a real calendar date in YYYY-MM-DD format.'); }
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(input.time)) return errorResult('Time must be 24-hour WIB in HH:mm or HH:mm:ss format.');
      if ([input.route, input.crewRows].some((value) => !value.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(value))) return errorResult('Route and crew must be visible option labels.');
      const tripFields = [
        { name: 'date', value: input.date },
        { name: 'time', value: input.time.length === 5 ? `${input.time}:00` : input.time },
        { name: 'route', value: input.route.replace(/\s+/g, ' ').trim() },
        { name: 'crew_rows', value: input.crewRows.replace(/\s+/g, ' ').trim() },
      ];
      if (input.description !== undefined) tripFields.push({ name: 'description', value: input.description });
      return submit('save_ibos_trip', { section: '/admin/scheduleview/', operation: 'create', fields: tripFields }, ctx, capabilities(ctx));
    });
    server.registerTool('apply_ibos_admin_action', {
      description: 'Create, edit, or delete a record after user approval. Discover the section and record, then inspect the actual form before supplying field names and values. Delete takes no fields.',
      inputSchema: z.strictObject({ section, page, operation, recordId, fields: fields.optional() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    }, async (input, ctx) => {
      if (!validTarget(input)) return errorResult('Invalid iBOS section, operation, or record ID.');
      if ((input.operation === 'delete' && input.fields?.length) || (input.operation !== 'delete' && !input.fields?.length) || !validFields(input.fields ?? [])) return errorResult('Invalid or duplicate iBOS form fields.');
      const canonical = { ...input, fields: input.fields ?? [] };
      return submit('apply_ibos_admin_action', canonical, ctx, capabilities(ctx));
    });
    registerIbosWorkspaceTools(server, runWorkspace, submit, capabilities);
    registerIbosSearchTool(server, runIbosForm);
    registerIbosBulkTool(server, submit, capabilities);
    return server;
}

export function startLiveMcp() {
  serveStdio(() => createLiveMcp());
}
