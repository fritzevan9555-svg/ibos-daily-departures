import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import { listIbosAdminSections, prepareIbosTrip } from './ibos-admin.mjs';
import { formatLiveReport, getLiveDepartures } from './live-departures.mjs';

export function startLiveMcp() {
  serveStdio(() => {
    const server = new McpServer({ name: 'ibos-daily-departures', version: '0.2.0' });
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
    return server;
  });
}
