import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import { formatLiveReport, getLiveDepartures } from './live-departures.mjs';

export function startLiveMcp() {
  serveStdio(() => {
    const server = new McpServer({ name: 'ibos-daily-departures', version: '0.1.0' });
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
    return server;
  });
}
