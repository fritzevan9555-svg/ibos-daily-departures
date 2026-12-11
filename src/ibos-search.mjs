import { z } from 'zod/v4';

const excludedSection = /[\/_-](?:new|edit|delete|remove|action|create|add|logout|login|signin|signout|account|profile|users?|password|auth|settings)(?:view|s|[\/_-]|$)/i;
const section = z.string().max(256).regex(/^\/admin\/(?:[a-zA-Z0-9_-]+\/)+$/)
  .refine((value) => !excludedSection.test(value), 'Use a section returned by list_ibos_admin_sections.');
const schema = z.strictObject({
  section,
  query: z.string().trim().min(1).max(150).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+$/),
  startPage: z.number().int().min(0).max(1000000).optional().describe('Zero-based start page. Defaults to 0.'),
  startOffset: z.number().int().min(0).max(100).optional().describe('Row offset from a previous continuation.'),
  maxPages: z.number().int().min(1).max(5).optional().describe('Maximum pages to read. Defaults to 3.'),
  limit: z.number().int().min(1).max(50).optional().describe('Maximum records to return. Defaults to 20.'),
});
const normalize = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const safeId = (value) => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value);
const safeStatuses = new Set(['access', 'layout', 'not_found']);

export function createIbosSearch(runIbosForm, { timeoutMs = 30000 } = {}) {
  if (typeof runIbosForm !== 'function') throw new TypeError('A browser runner is required');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000) throw new TypeError('Invalid search deadline');

  return async (input, { signal } = {}) => {
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { status: 'invalid', reason: 'input', records: [], continuation: null };
    const { section: path, query, startPage = 0, startOffset = 0, maxPages = 3, limit = 20 } = parsed.data;
    const normalized = normalize(query);
    if (!normalized) return { status: 'invalid', reason: 'input', records: [], continuation: null };
    const explicitId = /^(?:id:\s*|#)([a-z0-9_-]{1,128})$/i.exec(normalized);
    const terms = normalized.split(' ');
    const records = [];
    const cappedPages = [];
    let pagesRead = 0;
    const controller = new AbortController();
    let stopReason;
    const stop = (reason) => { stopReason ??= reason; controller.abort(); };
    const cancelled = () => stop('cancelled');
    if (signal?.aborted) cancelled();
    else signal?.addEventListener('abort', cancelled, { once: true });
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const aborted = new Promise((resolve) => {
      if (controller.signal.aborted) resolve(null);
      else controller.signal.addEventListener('abort', () => resolve(null), { once: true });
    });
    const incomplete = (reason, page, offset = 0) => ({
      status: pagesRead ? 'partial' : 'error', reason, records, cappedPages,
      continuation: page === null ? null : { startPage: page, startOffset: offset },
    });
    let page = startPage;
    let offset = startOffset;
    let account;
    try {
      for (let pages = 0; pages < maxPages; pages++) {
        if (stopReason) return incomplete(stopReason, page, offset);
        let result;
        try {
          const args = { phase: 'list', section: path };
          if (page !== 0) args.page = page;
          result = await Promise.race([
            runIbosForm(args, { signal: controller.signal }),
            aborted,
          ]);
        } catch {
          result = { status: 'layout' };
        }
        if (stopReason) return incomplete(stopReason, page, offset);
        if (result?.status !== 'ok') return incomplete(safeStatuses.has(result?.status) ? result.status : 'layout', page, offset);
        if (!Array.isArray(result.rows) || result.rows.length > 100 || offset > result.rows.length) return incomplete('layout', page, offset);
        if (typeof result.account === 'string') {
          if (account !== undefined && account !== result.account) return { status: 'error', reason: 'access', records: [], cappedPages: [], continuation: null };
          account = result.account;
        }
        const rows = result.rows;
        pagesRead++;
        if (rows.length === 100) cappedPages.push(page);
        for (let index = offset; index < rows.length; index++) {
          if (stopReason) return incomplete(stopReason, page, index);
          const row = rows[index];
          if (!row || typeof row.summary !== 'string' || row.summary.length > 300 ||
              (row.recordId !== null && !safeId(row.recordId)) ||
              typeof row.canEdit !== 'boolean' || typeof row.canDelete !== 'boolean') return incomplete('layout', page, index);
          const id = row.recordId?.toLowerCase();
          const summary = normalize(row.summary);
          const matches = explicitId ? id === explicitId[1] : terms.every((term) => term === id || summary.includes(term));
          if (!matches) continue;
          if (records.length === limit) return incomplete('limit', page, index);
          records.push({ section: path, page, recordId: row.recordId, canEdit: row.canEdit, canDelete: row.canDelete, summary: row.summary });
        }
        if (result.nextPage !== undefined && (!Number.isSafeInteger(result.nextPage) || result.nextPage !== page + 1 || result.nextPage > 1000000)) {
          return incomplete('pagination', null);
        }
        if (result.nextPage === undefined) {
          if (cappedPages.length) return incomplete('row_cap', null);
          return { status: 'ok', records, cappedPages, continuation: null };
        }
        page = result.nextPage;
        offset = 0;
      }
      return incomplete('maxPages', page);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancelled);
    }
  };
}

export function registerIbosSearchTool(server, runIbosForm) {
  const search = createIbosSearch(runIbosForm);
  server.registerTool('search_ibos_admin', {
    description: 'Search currently visible record summaries in one authorized iBOS admin section using its list pages. Discover the section with list_ibos_admin_sections. Terms must all match. For an exact stable ID, use id:42 or #42. Dates match the text shown on the page. Use startPage and startOffset from continuation with the same section and query. The list reader exposes up to 100 rows per page and 300 summary characters per row. cappedPages identifies pages that may have been truncated.',
    inputSchema: schema,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  }, async (input, ctx) => {
    const result = await search(input, { signal: ctx?.mcpReq?.signal });
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
      ...(['invalid', 'error'].includes(result.status) ? { isError: true } : {}),
    };
  });
}
